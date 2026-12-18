import {
  awardXp, hitChance, HP_XP_PER_DAMAGE, modifyHit, monsterDefenceRoll, playerOffenceModifier, resolveKill, rollHit,
  type Encounter, type CombatEvent,
} from './combat.ts';
import { getMonster, type MonsterDef } from './monsters.ts';
import { equippedSum, level, maxMana, type Player } from './player.ts';
import { recordQuestEvent } from './quests.ts';
import type { Rng } from './rng.ts';

export { maxMana };
export type SpellId = 'arcane_bolt' | 'fireball' | 'frost_blast' | 'lightning_bolt' | 'arcane_nova';
export interface SpellDef {
  id: SpellId;
  name: string;
  level: number;
  mana: number;
  baseMax: number;
  xp: number;
  color: string;
  chillTurns?: number;
  desc?: string;
}

export const SPELLS: readonly SpellDef[] = [
  { id: 'arcane_bolt', name: 'Arcane Bolt', level: 1, mana: 4, baseMax: 6, xp: 14, color: '#7c6cf0' },
  { id: 'fireball', name: 'Fireball', level: 10, mana: 8, baseMax: 13, xp: 28, color: '#f05a28' },
  { id: 'frost_blast', name: 'Frost Blast', level: 20, mana: 10, baseMax: 17, xp: 40, color: '#5ad2f4',
    chillTurns: 1, desc: 'Chills target, delaying their next attack.' },
  { id: 'lightning_bolt', name: 'Lightning Bolt', level: 30, mana: 14, baseMax: 24, xp: 58, color: '#9cf6ff' },
  { id: 'arcane_nova', name: 'Arcane Nova', level: 40, mana: 20, baseMax: 34, xp: 85, color: '#e6b8ff' },
];
export const SPELL_MAP = Object.fromEntries(SPELLS.map(s => [s.id, s])) as Record<SpellId, SpellDef>;

/** Magic bonus from every equipped item (staff, Amulet of Power, Slayer Helm…). */
export function magicBonus(p: Player): number {
  return equippedSum(p, 'magicBonus');
}

export function canCastSpell(p: Player, id: SpellId): boolean {
  const spell = SPELL_MAP[id];
  return !!spell && level(p, 'magic') >= spell.level && p.mana >= spell.mana;
}

/** Once per activity tick. */
export function regenMana(p: Player, inCombat: boolean): Player {
  const mana = Math.min(maxMana(p), p.mana + (inCombat ? 1 : 3));
  return mana === p.mana ? p : { ...p, mana };
}

/** Pass the target's remaining hp. The encounter owner schedules retaliation and consumes chill. */
export function castSpell(p: Player, monster: MonsterDef, spellId: SpellId, rng: Rng) {
  const events: CombatEvent[] = [];
  const ok = monster.hp > 0 && canCastSpell(p, spellId);
  let player = p;
  let damage = 0;
  const spell = SPELL_MAP[spellId];
  if (ok) {
    const roll = (level(p, 'magic') + 8) * (64 + magicBonus(p));
    // Combat triangle: Magic beats Melee monsters and is weak against Ranged ones.
    const mod = playerOffenceModifier(p, monster, 'magic');
    const hit = modifyHit(hitChance(roll, monsterDefenceRoll(monster)), spell.baseMax, mod);
    damage = Math.min(monster.hp, rollHit(rng, hit.accuracy, hit.max));
    events.push({ kind: 'hit', target: 'monster', amount: damage, style: 'magic', relation: mod.relation });
    player = recordQuestEvent({ ...p, mana: p.mana - spell.mana }, { kind: 'cast', spellId });
    player = awardXp(player, 'magic', spell.xp, events);
    if (damage) player = awardXp(player, 'hitpoints', Math.round(damage * HP_XP_PER_DAMAGE * 10) / 10, events);
    if (damage === monster.hp) player = resolveKill(player, monster, rng, events);
  }
  return {
    ok, player, events, damage, hit: damage > 0, chilledTurns: damage ? spell.chillTurns ?? 0 : 0,
    monsterHp: monster.hp - damage, monsterKilled: ok && damage === monster.hp,
    xpDrops: events.filter(e => e.kind === 'xp'), levelUps: events.filter(e => e.kind === 'levelup'),
    loot: events.find(e => e.kind === 'loot') ?? null,
  };
}

export function castEncounterSpell(p: Player, enc: Encounter, spellId: SpellId, rng: Rng) {
  const result = castSpell(p, { ...getMonster(enc.monsterId), hp: enc.monsterHp }, spellId, rng);
  const encounter: Encounter = {
    ...enc, monsterHp: result.monsterHp,
    status: result.monsterKilled ? 'won' : enc.status,
    chilledTurns: Math.max(enc.chilledTurns ?? 0, result.chilledTurns),
  };
  return { ...result, encounter };
}
