/**
 * Party Quest: "The Goblin King's Vault". Pure state machine shared by the
 * offline client (AI companions) and the authoritative server (live co-op).
 * Keep this file free of TS-only runtime syntax (enums etc.) so Node can
 * strip types and import it directly from server/.
 */
import type { Bonuses } from './items.ts';
import { getMonster } from './monsters.ts';
import { randInt, type Rng } from './rng.ts';

export type PQRole = 'fighter' | 'tank' | 'healer';
export type PQPhase = 'fighting' | 'intermission' | 'victory' | 'defeat';

export interface PQMemberInit {
  id: string;
  name: string;
  role: PQRole;
  isAI: boolean;
  maxHp: number;
  attack: number;
  strength: number;
  defence: number;
  bonuses: Bonuses;
  /** Weapon tier id for visuals (bronze..rune). */
  tier?: string;
}

export interface PQMember extends PQMemberInit {
  hp: number;
  alive: boolean;
}

export interface PQStageDef {
  bossId: string;
  title: string;
  special: 'none' | 'heal' | 'slam';
}

export const PQ_STAGES: PQStageDef[] = [
  { bossId: 'gatekeeper', title: 'Vault Gatekeepers', special: 'none' },
  { bossId: 'war_shaman', title: 'The War Shaman', special: 'heal' },
  { bossId: 'king_grimgor', title: 'King Grimgor', special: 'slam' },
];

export const PQ_INTERMISSION_TICKS = 2;
export const PQ_MAX_PARTY = 4;
export const PQ_LOG_SIZE = 40;

export interface PQState {
  phase: PQPhase;
  stage: number;
  bossId: string;
  bossHp: number;
  bossMaxHp: number;
  bossMaxHit: number;
  bossAttRoll: number;
  bossDefRoll: number;
  tick: number;
  intermission: number;
  members: PQMember[];
  log: string[];
  partyPower: number;
  /** Times the current boss has healed (capped so every fight can end). */
  bossHeals: number;
}

/** The War Shaman heals at most this many times per fight. */
export const PQ_MAX_BOSS_HEALS = 5;

export type PQAction = { type: 'eat'; memberId: string; amount: number };

export type PQEvent =
  | { kind: 'hit'; source: string; target: string; amount: number }
  | { kind: 'heal'; source: string; target: string; amount: number }
  | { kind: 'down'; target: string }
  | { kind: 'stage'; stage: number }
  | { kind: 'special'; text: string }
  | { kind: 'victory' }
  | { kind: 'defeat' };

export const BOSS = 'boss';

/** Same accuracy curve as solo combat (duplicated to keep this module standalone). */
function chance(a: number, d: number): number {
  return a > d ? 1 - (d + 2) / (2 * (a + 1)) : a / (2 * (d + 1));
}

export function partyPower(members: PQMemberInit[]): number {
  if (!members.length) return 1;
  const sum = members.reduce((n, m) => n + (m.attack + m.strength + m.defence) / 3, 0);
  return sum / members.length;
}

export function scaleBoss(stage: number, members: PQMemberInit[]) {
  const def = PQ_STAGES[stage];
  const m = getMonster(def.bossId);
  const n = Math.max(1, members.length);
  const power = partyPower(members);
  // HP grows with party size and strength; accuracy/defence track the party's level
  // so low- and high-level parties both get a fair (~55-65% hit chance) fight.
  const hp = Math.max(10, Math.round(m.hp * (0.4 + 0.45 * n) * (0.25 + power / 30)));
  const maxHit = Math.max(1, Math.round(m.maxHit * (0.45 + power / 40)));
  const lvl = power * 0.8 + stage * 2;
  return {
    bossId: def.bossId,
    bossHp: hp,
    bossMaxHp: hp,
    bossMaxHit: maxHit,
    bossAttRoll: Math.round((power * 0.8 + 8 + stage * 3) * 64),
    bossDefRoll: Math.round((lvl + 9) * (Math.round(power * 0.8) + stage * 4 + 64)),
    bossHeals: 0,
  };
}

export function createPQ(inits: PQMemberInit[]): PQState {
  if (inits.length < 1) throw new Error('A party needs at least one member');
  if (inits.length > PQ_MAX_PARTY) throw new Error('Party is full');
  const members = inits.map((m) => ({ ...m, hp: m.maxHp, alive: true }));
  return {
    phase: 'fighting',
    stage: 0,
    ...scaleBoss(0, inits),
    tick: 0,
    intermission: 0,
    members,
    log: [`Stage 1: ${PQ_STAGES[0].title} block the vault doors!`],
    partyPower: partyPower(inits),
  };
}

export function memberMaxHit(m: PQMemberInit): number {
  const eff = m.strength + 8;
  return Math.max(1, Math.floor(0.5 + (eff * (m.bonuses.str + 64)) / 480));
}

export function memberAttackRoll(m: PQMemberInit): number {
  return (m.attack + 3 + 8) * (m.bonuses.att + 64);
}

export function memberDefenceRoll(m: PQMemberInit): number {
  const roleBonus = m.role === 'tank' ? 24 : 0;
  return (m.defence + 8) * (m.bonuses.def + roleBonus + 64);
}

function pushLog(log: string[], text: string): string[] {
  const next = [...log, text];
  return next.length > PQ_LOG_SIZE ? next.slice(next.length - PQ_LOG_SIZE) : next;
}

/** Apply player actions (eating) immediately — usable between ticks. */
export function applyPQAction(s: PQState, a: PQAction): { state: PQState; events: PQEvent[] } {
  if (s.phase === 'victory' || s.phase === 'defeat') return { state: s, events: [] };
  const idx = s.members.findIndex((m) => m.id === a.memberId);
  if (idx < 0) return { state: s, events: [] };
  const m = s.members[idx];
  if (!m.alive || a.type !== 'eat') return { state: s, events: [] };
  const amount = Math.max(0, Math.min(Math.floor(a.amount), 30, m.maxHp - m.hp));
  const members = s.members.slice();
  members[idx] = { ...m, hp: m.hp + amount };
  return { state: { ...s, members }, events: [{ kind: 'heal', source: m.id, target: m.id, amount }] };
}

/** Advance the party quest by one tick. */
export function pqTick(s: PQState, rng: Rng): { state: PQState; events: PQEvent[] } {
  const events: PQEvent[] = [];
  if (s.phase === 'victory' || s.phase === 'defeat') return { state: s, events };
  let log = s.log;
  let members = s.members.map((m) => ({ ...m }));
  const tick = s.tick + 1;

  if (s.phase === 'intermission') {
    const left = s.intermission - 1;
    if (left > 0) return { state: { ...s, tick, intermission: left }, events };
    const stage = s.stage + 1;
    members = members.map((m) =>
      m.alive ? { ...m, hp: Math.min(m.maxHp, m.hp + Math.ceil(m.maxHp * 0.25)) } : { ...m, alive: true, hp: Math.ceil(m.maxHp * 0.5) },
    );
    log = pushLog(log, `Stage ${stage + 1}: ${PQ_STAGES[stage].title} appears!`);
    events.push({ kind: 'stage', stage });
    return {
      state: { ...s, ...scaleBoss(stage, members), phase: 'fighting', stage, tick, intermission: 0, members, log },
      events,
    };
  }

  let bossHp = s.bossHp;
  const bossName = getMonster(s.bossId).name;

  // Party turn
  for (const m of members) {
    if (!m.alive || bossHp <= 0) continue;
    if (m.role === 'healer' && m.isAI) {
      const hurt = members.filter((x) => x.alive && x.hp < x.maxHp * 0.6).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
      if (hurt) {
        const amt = Math.min(hurt.maxHp - hurt.hp, 2 + Math.floor(hurt.maxHp * 0.2));
        hurt.hp += amt;
        events.push({ kind: 'heal', source: m.id, target: hurt.id, amount: amt });
        log = pushLog(log, `${m.name} heals ${hurt.name} for ${amt}.`);
        continue;
      }
    }
    if (m.isAI && m.role === 'tank' && m.hp < m.maxHp * 0.35 && tick % 3 === 0) {
      const amt = Math.min(m.maxHp - m.hp, Math.ceil(m.maxHp * 0.3));
      m.hp += amt;
      events.push({ kind: 'heal', source: m.id, target: m.id, amount: amt });
      log = pushLog(log, `${m.name} eats a ration.`);
      continue;
    }
    const acc = chance(memberAttackRoll(m), s.bossDefRoll);
    const maxH = m.role === 'healer' ? Math.max(1, Math.floor(memberMaxHit(m) * 0.6)) : memberMaxHit(m);
    const dmg = rng() < acc ? Math.min(bossHp, randInt(rng, 0, maxH)) : 0;
    bossHp -= dmg;
    events.push({ kind: 'hit', source: m.id, target: BOSS, amount: dmg });
  }

  if (bossHp <= 0) {
    if (s.stage >= PQ_STAGES.length - 1) {
      log = pushLog(log, `${bossName} falls! The vault is yours!`);
      events.push({ kind: 'victory' });
      return { state: { ...s, bossHp: 0, phase: 'victory', tick, members, log }, events };
    }
    log = pushLog(log, `${bossName} is defeated!`);
    return { state: { ...s, bossHp: 0, phase: 'intermission', intermission: PQ_INTERMISSION_TICKS, tick, members, log }, events };
  }

  // Boss turn
  const stageDef = PQ_STAGES[s.stage];
  const alive = members.filter((m) => m.alive);
  let bossHeals = s.bossHeals ?? 0;
  if (stageDef.special === 'heal' && tick % 5 === 0 && bossHeals < PQ_MAX_BOSS_HEALS && bossHp < s.bossMaxHp) {
    const amt = Math.min(s.bossMaxHp - bossHp, Math.ceil(s.bossMaxHp * 0.04));
    if (amt > 0) {
      bossHp += amt;
      bossHeals++;
      events.push({ kind: 'heal', source: BOSS, target: BOSS, amount: amt });
      log = pushLog(log, `${bossName} chants and heals ${amt}!`);
    }
  } else if (stageDef.special === 'slam' && tick % 5 === 0) {
    events.push({ kind: 'special', text: 'GROUND SLAM!' });
    log = pushLog(log, `${bossName} slams the ground!`);
    for (const m of alive) {
      const dmg = Math.min(m.hp, randInt(rng, 0, Math.ceil(s.bossMaxHit * 0.6)));
      m.hp -= dmg;
      events.push({ kind: 'hit', source: BOSS, target: m.id, amount: dmg });
    }
  } else if (alive.length) {
    const tanks = alive.filter((m) => m.role === 'tank');
    const target = tanks.length && rng() < 0.65 ? tanks[0] : alive[Math.floor(rng() * alive.length)];
    const acc = chance(s.bossAttRoll, memberDefenceRoll(target));
    const dmg = rng() < acc ? Math.min(target.hp, randInt(rng, 0, s.bossMaxHit)) : 0;
    target.hp -= dmg;
    events.push({ kind: 'hit', source: BOSS, target: target.id, amount: dmg });
  }

  for (const m of members) {
    if (m.alive && m.hp <= 0) {
      m.alive = false;
      m.hp = 0;
      events.push({ kind: 'down', target: m.id });
      log = pushLog(log, `${m.name} has fallen!`);
    }
  }

  if (!members.some((m) => m.alive)) {
    log = pushLog(log, 'The party has been wiped out\u2026');
    events.push({ kind: 'defeat' });
    return { state: { ...s, bossHp, bossHeals, phase: 'defeat', tick, members, log }, events };
  }

  return { state: { ...s, bossHp, bossHeals, tick, members, log }, events };
}

export interface PQLoot {
  gp: number;
  items: { id: string; qty: number }[];
}

const PQ_TABLE: { id: string; chance: number; min: number; max: number }[] = [
  { id: 'goblin_crown', chance: 0.1, min: 1, max: 1 },
  { id: 'ruby', chance: 0.45, min: 1, max: 2 },
  { id: 'mystic_gem', chance: 0.5, min: 1, max: 3 },
  { id: 'lobster', chance: 0.6, min: 2, max: 4 },
  { id: 'mithril_body', chance: 0.15, min: 1, max: 1 },
  { id: 'adamant_weapon', chance: 0.1, min: 1, max: 1 },
  { id: 'rune_helm', chance: 0.04, min: 1, max: 1 },
  // v4 chase drop from King Grimgor's vault.
  { id: 'ring_of_fortune', chance: 0.03, min: 1, max: 1 },
];

export function rollPQLoot(rng: Rng): PQLoot {
  const items: PQLoot['items'] = [];
  for (const e of PQ_TABLE) if (rng() < e.chance) items.push({ id: e.id, qty: randInt(rng, e.min, e.max) });
  return { gp: randInt(rng, 400, 1200), items };
}

/** AI companions, scaled to roughly match the player. */
export function aiCompanion(kind: 'alan' | 'lyra', ref: PQMemberInit): PQMemberInit {
  const lvl = Math.max(5, Math.round((ref.attack + ref.strength + ref.defence) / 3));
  if (kind === 'alan') {
    return {
      id: 'ai_alan', name: 'Sir Alan', role: 'tank', isAI: true,
      maxHp: Math.max(15, Math.round(ref.maxHp * 1.3)), attack: lvl, strength: Math.max(1, lvl - 2), defence: lvl + 5,
      bonuses: { att: ref.bonuses.att, str: ref.bonuses.str, def: ref.bonuses.def + 20 }, tier: ref.tier,
    };
  }
  return {
    id: 'ai_lyra', name: 'Lyra', role: 'healer', isAI: true,
    maxHp: Math.max(10, Math.round(ref.maxHp * 0.9)), attack: lvl, strength: Math.max(1, lvl - 4), defence: Math.max(1, lvl - 2),
    bonuses: { att: Math.round(ref.bonuses.att * 0.6), str: Math.round(ref.bonuses.str * 0.6), def: Math.round(ref.bonuses.def * 0.6) }, tier: ref.tier,
  };
}

/** Auto-eat threshold (fraction of max HP) used in the Party Quest. */
export const PQ_AUTO_EAT_THRESHOLD = 0.4;
/** Minimum time between two eats by the same player (ms), enforced by client and server. */
export const PQ_EAT_COOLDOWN_MS = 1200;

/**
 * Should the local player auto-eat right now? Only while actively fighting
 * (never in the lobby, during intermission, or after victory/defeat).
 */
export function pqShouldAutoEat(s: PQState | null, memberId: string, autoEat: boolean): boolean {
  if (!autoEat || !s || s.phase !== 'fighting') return false;
  const me = s.members.find((m) => m.id === memberId);
  return !!me && me.alive && me.hp > 0 && me.hp < me.maxHp * PQ_AUTO_EAT_THRESHOLD;
}
