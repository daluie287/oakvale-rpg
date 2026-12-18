import { recordQuestEvent } from './quests.ts';
import { addItem, findSlot, removeAt } from './inventory.ts';
import { getItem, type Bonuses } from './items.ts';
import { getMonster, type MonsterDef } from './monsters.ts';
import { gearBonuses, grantXp, level, MAX_GP, maxHp, type CombatStyle, type Player } from './player.ts';
import { randInt, type Rng } from './rng.ts';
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
  | { kind: 'hit'; target: 'monster' | 'player'; amount: number }
  | { kind: 'xp'; skill: SkillId; amount: number }
  | { kind: 'heal'; amount: number; item: string }
  | { kind: 'levelup'; skill: SkillId; level: number }
  | { kind: 'kill'; monsterId: string }
  | { kind: 'loot'; gp: number; items: { id: string; qty: number }[]; lost: { id: string; qty: number }[] }
  | { kind: 'death' }
  | { kind: 'log'; text: string };

export function startEncounter(monsterId: string): Encounter {
  return { monsterId, monsterHp: getMonster(monsterId).hp, status: 'fighting', ticks: 0 };
}

export function rollLoot(m: MonsterDef, rng: Rng): { gp: number; items: { id: string; qty: number }[] } {
  const items: { id: string; qty: number }[] = [];
  for (const d of m.drops) {
    if (rng() < d.chance) items.push({ id: d.item, qty: randInt(rng, d.min, d.max) });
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
  const loot = rollLoot(m, rng);
  let inv = player.inventory;
  const got: { id: string; qty: number }[] = [];
  const lost: { id: string; qty: number }[] = [];
  for (const it of loot.items) {
    const r = addItem(inv, it.id, it.qty);
    inv = r.inv;
    if (r.added > 0) got.push({ id: it.id, qty: r.added });
    if (r.leftover > 0) lost.push({ id: it.id, qty: r.leftover });
  }
  const kills = { ...player.stats.kills, [m.id]: (player.stats.kills[m.id] ?? 0) + 1 };
  player = { ...player, inventory: inv, gp: Math.min(MAX_GP, player.gp + loot.gp), stats: { ...player.stats, kills } };
  events.push({ kind: 'loot', gp: loot.gp, items: got, lost });
  if (lost.length) events.push({ kind: 'log', text: 'Your inventory is full! Some loot was left behind.' });
  return recordQuestEvent(player, { kind: 'kill', monsterId: m.id, zone: m.zone });
}

/** Resolve one combat tick: player swings, monster swings back, auto-eat, death/loot. */
export function combatTick(p: Player, enc: Encounter, rng: Rng): { player: Player; encounter: Encounter; events: CombatEvent[] } {
  const events: CombatEvent[] = [];
  if (enc.status !== 'fighting') return { player: p, encounter: enc, events };
  const m = getMonster(enc.monsterId);
  let player = p;
  let encounter: Encounter = { ...enc, ticks: enc.ticks + 1 };

  // Player attack
  const stats = playerMelee(player);
  const acc = hitChance(attackRoll(stats), monsterDefenceRoll(m));
  const dmg = Math.min(encounter.monsterHp, rollHit(rng, acc, maxHit(stats)));
  events.push({ kind: 'hit', target: 'monster', amount: dmg });
  encounter.monsterHp -= dmg;
  if (dmg > 0) {
    player = awardXp(player, STYLE_INFO[player.combatStyle].skill, dmg * XP_PER_DAMAGE, events);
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
