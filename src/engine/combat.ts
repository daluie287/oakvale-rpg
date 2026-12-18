import { recordQuestEvent } from './quests.ts';
import { addItem, findSlot, removeAt } from './inventory.ts';
import { getItem, type Bonuses } from './items.ts';
import { getMonster, monsterWeakness, type AttackStyle, type MonsterDef } from './monsters.ts';
import { equippedSum, gearBonuses, grantXp, level, MAX_GP, maxHp, rangedBonus, rareDropBonus, type CombatStyle, type Player } from './player.ts';
import { randInt, type Rng } from './rng.ts';
import { isOnTask, recordSlayerKill } from './slayer.ts';
import type { SkillId } from './xp.ts';

export const TICK_MS = 1800;
export const AUTO_EAT_THRESHOLD = 0.4;
export const XP_PER_DAMAGE = 4;
export const HP_XP_PER_DAMAGE = 4 / 3;
export const STYLE_BONUS = 3;

export const STYLE_INFO: Record<CombatStyle, { label: string; skill: SkillId; desc: string }> = {
  accurate: { label: 'Accurate', skill: 'attack', desc: 'Attack XP, +accuracy' },
  aggressive: { label: 'Aggressive', skill: 'strength', desc: 'Strength XP, +max hit' },
  defensive: { label: 'Defensive', skill: 'defence', desc: 'Defence XP, +defence' },
};

// ---------------------------------------------------------------- Math

/** Classic accuracy formula comparing attack roll vs defence roll. */
export function hitChance(attackRoll: number, defenceRoll: number): number {
  if (attackRoll > defenceRoll) return 1 - (defenceRoll + 2) / (2 * (attackRoll + 1));
  return attackRoll / (2 * (defenceRoll + 1));
}

export interface MeleeStats {
  attack: number;
  strength: number;
  defence: number;
  bonuses: Bonuses;
  style: CombatStyle;
}

export function playerMelee(p: Player): MeleeStats {
  return {
    attack: level(p, 'attack'),
    strength: level(p, 'strength'),
    defence: level(p, 'defence'),
    bonuses: gearBonuses(p),
    style: p.combatStyle,
  };
}

export function attackRoll(s: MeleeStats): number {
  const eff = s.attack + (s.style === 'accurate' ? STYLE_BONUS : 0) + 8;
  return eff * (s.bonuses.att + 64);
}

export function maxHit(s: MeleeStats): number {
  const eff = s.strength + (s.style === 'aggressive' ? STYLE_BONUS : 0) + 8;
  return Math.max(1, Math.floor(0.5 + (eff * (s.bonuses.str + 64)) / 480));
}

export function defenceRoll(s: MeleeStats): number {
  const eff = s.defence + (s.style === 'defensive' ? STYLE_BONUS : 0) + 8;
  return eff * (s.bonuses.def + 64);
}

export function monsterAttackRoll(m: MonsterDef): number {
  return (m.att + 9) * 64;
}

export function monsterDefenceRoll(m: MonsterDef): number {
  return (m.def + 9) * (m.defBonus + 64);
}

// ---------------------------------------------------------------- Combat triangle & Ranged

export type CombatRelation = 'advantage' | 'neutral' | 'disadvantage';
export interface CombatModifier {
  accMult: number;
  dmgMult: number;
  relation: CombatRelation;
}

export const TRIANGLE_ADVANTAGE = { accMult: 1.25, dmgMult: 1.2 } as const;
export const TRIANGLE_DISADVANTAGE = { accMult: 0.85, dmgMult: 0.85 } as const;

/**
 * Melee > Ranged > Magic > Melee. `attackerStyle` attacking `defenderStyle`: advantage when the
 * defender is weak to the attacker, disadvantage when the defender's style beats the attacker's.
 */
export function combatTriangleModifier(attackerStyle: AttackStyle, defenderStyle: AttackStyle): CombatModifier {
  if (monsterWeakness(defenderStyle) === attackerStyle) return { ...TRIANGLE_ADVANTAGE, relation: 'advantage' };
  if (monsterWeakness(attackerStyle) === defenderStyle) return { ...TRIANGLE_DISADVANTAGE, relation: 'disadvantage' };
  return { accMult: 1, dmgMult: 1, relation: 'neutral' };
}

/** Regular combat ticks fire arrows with a bow wielded, else swing in melee. */
export function playerAttackStyle(p: Player): AttackStyle {
  const w = p.equipment.weapon;
  return w && getItem(w).weaponStyle === 'ranged' ? 'ranged' : 'melee';
}

/** Triangle modifier × Slayer Helm on-task bonus for the player attacking `m` with `style`. */
export function playerOffenceModifier(p: Player, m: MonsterDef, style: AttackStyle): CombatModifier {
  const mod = combatTriangleModifier(style, m.combatStyle);
  const onTask = isOnTask(p, m.id) ? equippedSum(p, 'onTaskBonus') : 0;
  return onTask > 0 ? { ...mod, accMult: mod.accMult * (1 + onTask), dmgMult: mod.dmgMult * (1 + onTask) } : mod;
}

/** Apply a modifier to a raw hit chance / max hit. */
export function modifyHit(accuracy: number, max: number, mod: Pick<CombatModifier, 'accMult' | 'dmgMult'>): { accuracy: number; max: number } {
  return { accuracy: Math.min(1, accuracy * mod.accMult), max: Math.max(1, Math.floor(max * mod.dmgMult)) };
}

export function rangedAttackRoll(p: Player): number {
  const eff = level(p, 'ranged') + (p.combatStyle === 'accurate' ? STYLE_BONUS : 0) + 8;
  return eff * (rangedBonus(p) + 64);
}

export function rangedMaxHit(p: Player): number {
  const eff = level(p, 'ranged') + (p.combatStyle === 'aggressive' ? STYLE_BONUS : 0) + 8;
  return Math.max(1, Math.floor(0.5 + (eff * (rangedBonus(p) + 64)) / 480));
}

/** Roll a hit: returns damage (0 = miss / blue splat). */
export function rollHit(rng: Rng, accuracy: number, max: number): number {
  if (rng() >= accuracy) return 0;
  return randInt(rng, 0, max);
}

// ---------------------------------------------------------------- Encounter

export interface Encounter {
  monsterId: string;
  monsterHp: number;
  status: 'fighting' | 'won' | 'lost' | 'fled';
  ticks: number;
  chilledTurns?: number;
}

export type CombatEvent =
  /** `style` / `relation` are set on the player's attacks (arrows, melee swings, spells). */
  | { kind: 'hit'; target: 'monster' | 'player'; amount: number; style?: AttackStyle; relation?: CombatRelation }
  | { kind: 'xp'; skill: SkillId; amount: number }
  | { kind: 'heal'; amount: number; item: string }
  | { kind: 'levelup'; skill: SkillId; level: number }
  | { kind: 'kill'; monsterId: string }
  /**
   * `items` went to the bag, `lost` didn't fit in it (auto-loot on, bag full). Nothing is destroyed:
   * `ground` lists every drop left on the ground for the player to pick up — all of them with
   * auto-loot off, or exactly the `lost` overflow with auto-loot on. `rare` = ids of chase drops in
   * this kill that were actually stored in the bag or placed on the ground.
   */
  | {
    kind: 'loot'; gp: number; items: { id: string; qty: number }[]; lost: { id: string; qty: number }[];
    ground?: { id: string; qty: number }[]; rare?: string[];
  }
  | { kind: 'slayer'; monsterId: string; killed: number; target: number; completed: boolean; points: number; gp: number }
  | { kind: 'death' }
  | { kind: 'log'; text: string };

export function startEncounter(monsterId: string): Encounter {
  return { monsterId, monsterHp: getMonster(monsterId).hp, status: 'fighting', ticks: 0 };
}

/** Roll a monster's drop table. `rareBonus` (e.g. 0.25) boosts the chance of drops marked `rare`. */
export function rollLoot(m: MonsterDef, rng: Rng, rareBonus = 0): { gp: number; items: { id: string; qty: number }[] } {
  const items: { id: string; qty: number }[] = [];
  const boost = 1 + Math.max(0, rareBonus);
  for (const d of m.drops) {
    const chance = d.rare ? Math.min(1, d.chance * boost) : d.chance;
    if (rng() < chance) items.push({ id: d.item, qty: randInt(rng, d.min, d.max) });
  }
  return { gp: randInt(rng, m.gp[0], m.gp[1]), items };
}

/** Add XP and collect level-up events (Hitpoints level-ups also heal 1). */
export function awardXp(p: Player, skill: SkillId, amount: number, events: CombatEvent[]): Player {
  const r = grantXp(p, skill, amount);
  let player = r.player;
  events.push({ kind: 'xp', skill, amount });
  if (r.levelUp) {
    events.push({ kind: 'levelup', skill, level: r.levelUp });
    if (skill === 'hitpoints') player = { ...player, hp: Math.min(maxHp(player), player.hp + 1) };
  }
  return player;
}

/** Eat the food in a slot. */
export function eatAt(p: Player, slot: number): { player: Player; healed: number; item: string | null } {
  const s = p.inventory[slot];
  if (!s) return { player: p, healed: 0, item: null };
  const def = getItem(s.id);
  if (def.kind !== 'food' || !def.heal) return { player: p, healed: 0, item: null };
  const mhp = maxHp(p);
  const healed = Math.min(def.heal, mhp - p.hp);
  const inv = removeAt(p.inventory, slot, 1).inv;
  return { player: { ...p, inventory: inv, hp: p.hp + healed }, healed, item: s.id };
}

export function firstFoodSlot(p: Player): number {
  return findSlot(p.inventory, (id) => getItem(id).kind === 'food');
}

export function shouldAutoEat(p: Player): boolean {
  return p.autoEat && p.hp > 0 && p.hp < maxHp(p) * AUTO_EAT_THRESHOLD && firstFoodSlot(p) >= 0;
}

/** Death: safe respawn in Oakvale with full HP, no item loss in v1. */
export function respawn(p: Player): Player {
  return { ...p, hp: maxHp(p), stats: { ...p.stats, deaths: p.stats.deaths + 1 } };
}

export function resolveKill(player: Player, m: MonsterDef, rng: Rng, events: CombatEvent[]): Player {
  events.push({ kind: 'kill', monsterId: m.id });
  const loot = rollLoot(m, rng, rareDropBonus(player));
  let inv = player.inventory;
  const got: { id: string; qty: number }[] = [];
  const lost: { id: string; qty: number }[] = [];
  // Auto-loot off: items stay on the ground (coins always go to the pouch).
  const autoLoot = player.autoLoot !== false;
  for (const it of autoLoot ? loot.items : []) {
    const r = addItem(inv, it.id, it.qty);
    inv = r.inv;
    if (r.added > 0) got.push({ id: it.id, qty: r.added });
    if (r.leftover > 0) lost.push({ id: it.id, qty: r.leftover });
  }
  // Auto-loot on but the bag is full: the overflow falls to the ground instead of vanishing.
  const ground = autoLoot ? lost : loot.items;
  // Only celebrate chase drops that really ended up somewhere (bag or ground).
  const rare = [...new Set([...got, ...ground].filter((it) => it.qty > 0 && getItem(it.id).rare).map((it) => it.id))];
  const kills = { ...player.stats.kills, [m.id]: (player.stats.kills[m.id] ?? 0) + 1 };
  player = { ...player, inventory: inv, gp: Math.min(MAX_GP, player.gp + loot.gp), stats: { ...player.stats, kills } };
  events.push({ kind: 'loot', gp: loot.gp, items: got, lost, ...(ground.length ? { ground } : {}), ...(rare.length ? { rare } : {}) });
  if (lost.length) events.push({ kind: 'log', text: 'Your inventory is full! The rest of the loot drops to the ground.' });
  const sl = recordSlayerKill(player, m.id);
  if (sl.progressed) {
    player = sl.player;
    const task = sl.completed ?? player.slayer.active!;
    for (const x of sl.xp) events.push({ kind: 'xp', skill: x.skill, amount: x.amount });
    for (const l of sl.levelUps) events.push({ kind: 'levelup', skill: l.skill, level: l.level });
    events.push({
      kind: 'slayer', monsterId: m.id, killed: sl.completed ? task.target : task.killed, target: task.target,
      completed: !!sl.completed, points: sl.completed?.rewardPoints ?? 0, gp: sl.completed?.rewardGp ?? 0,
    });
  }
  return recordQuestEvent(player, { kind: 'kill', monsterId: m.id, zone: m.zone });
}

/** Resolve one combat tick: player swings, monster swings back, auto-eat, death/loot. */
export function combatTick(p: Player, enc: Encounter, rng: Rng): { player: Player; encounter: Encounter; events: CombatEvent[] } {
  const events: CombatEvent[] = [];
  if (enc.status !== 'fighting') return { player: p, encounter: enc, events };
  const m = getMonster(enc.monsterId);
  let player = p;
  let encounter: Encounter = { ...enc, ticks: enc.ticks + 1 };

  // Player attack: melee swing, or an arrow with a bow wielded (Ranged level + rangedBonus).
  const stats = playerMelee(player);
  const style = playerAttackStyle(player);
  const mod = playerOffenceModifier(player, m, style);
  const raw = style === 'ranged'
    ? { accuracy: hitChance(rangedAttackRoll(player), monsterDefenceRoll(m)), max: rangedMaxHit(player) }
    : { accuracy: hitChance(attackRoll(stats), monsterDefenceRoll(m)), max: maxHit(stats) };
  const hit = modifyHit(raw.accuracy, raw.max, mod);
  const dmg = Math.min(encounter.monsterHp, rollHit(rng, hit.accuracy, hit.max));
  events.push({ kind: 'hit', target: 'monster', amount: dmg, style, relation: mod.relation });
  encounter.monsterHp -= dmg;
  if (dmg > 0) {
    const skill = style === 'ranged' ? 'ranged' : STYLE_INFO[player.combatStyle].skill;
    player = awardXp(player, skill, dmg * XP_PER_DAMAGE, events);
    player = awardXp(player, 'hitpoints', Math.round(dmg * HP_XP_PER_DAMAGE * 10) / 10, events);
  }

  if (encounter.monsterHp <= 0) {
    encounter = { ...encounter, monsterHp: 0, status: 'won' };
    player = resolveKill(player, m, rng, events);
    return { player, encounter, events };
  }

  // Monster attack
  if (encounter.chilledTurns) {
    encounter.chilledTurns--;
    return { player, encounter, events };
  }
  const mAcc = hitChance(monsterAttackRoll(m), defenceRoll(stats));
  const taken = Math.min(player.hp, rollHit(rng, mAcc, m.maxHit));
  events.push({ kind: 'hit', target: 'player', amount: taken });
  player = { ...player, hp: player.hp - taken };

  if (player.hp <= 0) {
    events.push({ kind: 'death' });
    events.push({ kind: 'log', text: `Oh dear, you are dead! You wake up in Oakvale Village.` });
    player = respawn(player);
    encounter = { ...encounter, status: 'lost' };
    return { player, encounter, events };
  }

  if (shouldAutoEat(player)) {
    const r = eatAt(player, firstFoodSlot(player));
    player = r.player;
    if (r.item) events.push({ kind: 'heal', amount: r.healed, item: r.item });
  }
  return { player, encounter, events };
}

export function flee(enc: Encounter): Encounter {
  return enc.status === 'fighting' ? { ...enc, status: 'fled' } : enc;
}
