import { sanitizeQuests, type QuestProgress } from './questData.ts';
import { EQUIP_SLOTS, getItem, isItem, type Bonuses, type EquipSlot, type ItemDef } from './items.ts';
import { defaultSlayerState, sanitizeSlayer, type SlayerState } from './slayerState.ts';
import { emptyInventory, addItem, INVENTORY_SIZE, MAX_SAFE_QUANTITY, type Inventory } from './inventory.ts';
import { HITPOINTS_START_XP, SKILLS, combatLevel, levelForXp, type SkillId } from './xp.ts';

/** Per-skill XP cap. */
export const MAX_XP = 200_000_000;
/** Coin pouch cap. */
export const MAX_GP = MAX_SAFE_QUANTITY;

/** Coins every new adventurer starts with (enough for a Bronze or Iron pickaxe). */
export const STARTER_GP = 500;

export type CombatStyle = 'accurate' | 'aggressive' | 'defensive';

export interface PlayerStats {
  kills: Record<string, number>;
  deaths: number;
  pqClears: number;
  itemsCooked: number;
  logsCut: number;
  fishCaught: number;
  oresMined: number;
  /** Bars smelted + items forged (v4; missing on older saves). */
  itemsSmithed?: number;
}

/** One-time markers persisted on the save (e.g. account boosts that must never re-apply). */
export interface PlayerFlags {
  /** The Level 20 boost (`applyLevelBoost`) has been applied to this save. */
  boost20?: boolean;
  boost40?: boolean;
  /** The v4 Level 40 boost (Smithing, Ranged & a Magic Bow) has been applied. */
  boost40v4?: boolean;
}

export interface Player {
  /**
   * Save format version (v3 adds Magic, mana and quests; v4 adds Smithing, Ranged, the accessory slot,
   * Slayer and auto-loot). Older saves are migrated by sanitizePlayer.
   */
  version: 4;
  name: string;
  xp: Record<SkillId, number>;
  hp: number;
  mana: number;
  quests: Record<string, QuestProgress>;
  gp: number;
  inventory: Inventory;
  bank: Record<string, number>;
  equipment: Partial<Record<EquipSlot, string>>;
  combatStyle: CombatStyle;
  autoEat: boolean;
  /** On: drops go straight to the bag. Off: they fall to the ground as piles to pick up. */
  autoLoot: boolean;
  slayer: SlayerState;
  stats: PlayerStats;
  /** One-time markers (optional: saves without it simply have no flags set). */
  flags?: PlayerFlags;
  createdAt: number;
  updatedAt: number;
}

export function newPlayer(name: string, now = Date.now()): Player {
  const xp = Object.fromEntries(SKILLS.map((s) => [s, 0])) as Record<SkillId, number>;
  xp.hitpoints = HITPOINTS_START_XP;
  let inv = emptyInventory();
  inv = addItem(inv, 'shrimp', 3).inv;
  inv = addItem(inv, 'bread', 2).inv;
  return {
    version: 4,
    name,
    xp,
    hp: 10,
    mana: manaForLevel(1),
    quests: {},
    gp: STARTER_GP,
    inventory: inv,
    bank: {},
    equipment: { weapon: 'bronze_weapon', shield: 'bronze_shield' },
    combatStyle: 'accurate',
    autoEat: true,
    autoLoot: true,
    slayer: defaultSlayerState(),
    stats: { kills: {}, deaths: 0, pqClears: 0, itemsCooked: 0, logsCut: 0, fishCaught: 0, oresMined: 0, itemsSmithed: 0 },
    createdAt: now,
    updatedAt: now,
  };
}

/** Alias used by the v2 spec / docs. */
export const createNewPlayer = newPlayer;

export function level(p: Player, skill: SkillId): number {
  return levelForXp(p.xp[skill]);
}

export function maxHp(p: Player): number {
  return level(p, 'hitpoints');
}

export function playerCombatLevel(p: Player): number {
  return combatLevel(
    level(p, 'attack'), level(p, 'strength'), level(p, 'defence'), level(p, 'hitpoints'), level(p, 'magic'), level(p, 'ranged'),
  );
}

export function totalLevel(p: Player): number {
  return SKILLS.reduce((n, s) => n + level(p, s), 0);
}

export function totalXp(p: Player): number {
  return SKILLS.reduce((n, s) => n + Math.floor(p.xp[s]), 0);
}

export function gearBonuses(p: Player): Bonuses {
  const b: Bonuses = { att: 0, str: 0, def: 0 };
  for (const slot of EQUIP_SLOTS) {
    const id = p.equipment[slot];
    if (!id || !isItem(id)) continue;
    const bon = getItem(id).bonuses;
    if (!bon) continue;
    b.att += bon.att;
    b.str += bon.str;
    b.def += bon.def;
  }
  return b;
}

/** Sum of a numeric item stat (e.g. `rangedBonus`) over every equipped item. */
export function equippedSum(p: Player, key: 'magicBonus' | 'rangedBonus' | 'rareDropBonus' | 'onTaskBonus'): number {
  let n = 0;
  for (const slot of EQUIP_SLOTS) {
    const id = p.equipment[slot];
    if (!id || !isItem(id)) continue;
    const v: ItemDef[typeof key] = getItem(id)[key];
    if (typeof v === 'number') n += v;
  }
  return n;
}

/** Ranged accuracy / strength bonus from all equipped items. */
export function rangedBonus(p: Player): number {
  return equippedSum(p, 'rangedBonus');
}

/** Extra rare-drop chance: equipped items (Ring of Fortune) + the Slayer Rare Drop Charm. */
export function rareDropBonus(p: Player): number {
  return equippedSum(p, 'rareDropBonus') + (p.slayer?.unlockedCharm ? 0.25 : 0);
}

/**
 * Validate & repair a save loaded from untrusted JSON (localStorage, import, server).
 * Returns null if it is not recognisably a save.
 */
export function sanitizePlayer(raw: unknown): Player | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !r.xp || typeof r.xp !== 'object') return null;
  const base = newPlayer(r.name.slice(0, 20));
  /** Non-negative finite number or the default. */
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
  /** Whole number in [0, max] (huge / fractional / negative input is clamped or defaulted). */
  const int = (v: unknown, d: number, max = MAX_SAFE_QUANTITY) => Math.min(max, Math.floor(num(v, d)));
  const xpIn = r.xp as Record<string, unknown>;
  // Skills missing from older saves (e.g. `mining`) start at 0 XP (level 1).
  for (const s of SKILLS) base.xp[s] = Math.min(MAX_XP, num(xpIn[s], base.xp[s]));
  if (base.xp.hitpoints < HITPOINTS_START_XP) base.xp.hitpoints = HITPOINTS_START_XP;
  base.gp = int(r.gp, base.gp, MAX_GP);
  if (Array.isArray(r.inventory)) {
    const inv = emptyInventory();
    for (let i = 0; i < INVENTORY_SIZE; i++) {
      const s = r.inventory[i] as { id?: unknown; qty?: unknown } | null;
      if (s && typeof s.id === 'string' && isItem(s.id)) {
        const q = int(s.qty, 0);
        if (q > 0) inv[i] = { id: s.id, qty: getItem(s.id).stackable ? q : 1 };
      }
    }
    base.inventory = inv;
  }
  base.bank = {};
  if (r.bank && typeof r.bank === 'object') {
    for (const [id, q] of Object.entries(r.bank as Record<string, unknown>)) {
      const n = int(q, 0);
      if (isItem(id) && n > 0) base.bank[id] = n;
    }
  }
  base.equipment = {};
  if (r.equipment && typeof r.equipment === 'object') {
    const eq = r.equipment as Record<string, unknown>;
    for (const slot of EQUIP_SLOTS) {
      const id = eq[slot];
      if (typeof id !== 'string' || !isItem(id)) continue;
      const def = getItem(id);
      if (def.slot !== slot) continue;
      if (def.req && levelForXp(base.xp[def.req.skill]) < def.req.level) {
        // Level requirement not met: unequip into the bag, or the bank if the bag is full.
        const res = addItem(base.inventory, id, 1);
        if (res.added > 0) base.inventory = res.inv;
        else base.bank[id] = Math.min(MAX_SAFE_QUANTITY, (base.bank[id] ?? 0) + 1);
        continue;
      }
      base.equipment[slot] = id;
    }
  }
  if (r.combatStyle === 'accurate' || r.combatStyle === 'aggressive' || r.combatStyle === 'defensive') base.combatStyle = r.combatStyle;
  if (typeof r.autoEat === 'boolean') base.autoEat = r.autoEat;
  // v1–v3 saves have no autoLoot: default on (drops keep going to the bag as before).
  if (typeof r.autoLoot === 'boolean') base.autoLoot = r.autoLoot;
  base.slayer = sanitizeSlayer(r.slayer);
  if (r.stats && typeof r.stats === 'object') {
    const st = r.stats as Record<string, unknown>;
    base.stats.deaths = int(st.deaths, 0);
    base.stats.pqClears = int(st.pqClears, 0);
    base.stats.itemsCooked = int(st.itemsCooked, 0);
    base.stats.logsCut = int(st.logsCut, 0);
    base.stats.fishCaught = int(st.fishCaught, 0);
    base.stats.oresMined = int(st.oresMined, 0);
    base.stats.itemsSmithed = int(st.itemsSmithed, 0);
    if (st.kills && typeof st.kills === 'object') {
      for (const [k, v] of Object.entries(st.kills as Record<string, unknown>).slice(0, 200)) {
        if (k === '__proto__' || k.length > 40) continue;
        base.stats.kills[k] = int(v, 0);
      }
    }
  }
  if (r.flags && typeof r.flags === 'object') {
    const fl = r.flags as Record<string, unknown>;
    if (fl.boost20 === true) base.flags = { ...base.flags, boost20: true };
    if (fl.boost40 === true) base.flags = { ...base.flags, boost40: true };
    if (fl.boost40v4 === true) base.flags = { ...base.flags, boost40v4: true };
  }
  base.createdAt = int(r.createdAt, base.createdAt, Number.MAX_SAFE_INTEGER);
  base.updatedAt = int(r.updatedAt, base.updatedAt, Number.MAX_SAFE_INTEGER);
  base.hp = Math.min(maxHp(base), Math.max(1, Math.floor(num(r.hp, maxHp(base)))));
  const cap = maxMana(base);
  base.mana = typeof r.mana === 'number' ? int(Math.max(0, r.mana), cap, cap) : cap;
  base.quests = sanitizeQuests(r.quests);
  return base;
}

/** Grant XP; returns the new player and any level-ups. */
export function grantXp(p: Player, skill: SkillId, amount: number): { player: Player; levelUp: number | null } {
  if (!(amount > 0) || !Number.isFinite(amount)) return { player: p, levelUp: null };
  const before = levelForXp(p.xp[skill]);
  const xp = { ...p.xp, [skill]: Math.min(MAX_XP, p.xp[skill] + amount) };
  const after = levelForXp(xp[skill]);
  return { player: { ...p, xp }, levelUp: after > before ? after : null };
}

const manaForLevel = (magic: number) => 10 + 2 * magic;

export function maxMana(p: Player): number {
  const weapon = p.equipment.weapon;
  return manaForLevel(level(p, 'magic')) + (weapon ? getItem(weapon).manaBonus ?? 0 : 0);
}
