import { describe, expect, it } from 'vitest';
import {
  BOSS,
  PQ_INTERMISSION_TICKS,
  PQ_LOG_SIZE,
  PQ_MAX_PARTY,
  PQ_STAGES,
  aiCompanion,
  applyPQAction,
  createPQ,
  memberDefenceRoll,
  pqShouldAutoEat,
  pqTick,
  rollPQLoot,
  scaleBoss,
  type PQEvent,
  type PQMemberInit,
  type PQRole,
  type PQState,
} from '../src/engine/pq.ts';
import { isItem } from '../src/engine/items.ts';
import { mulberry32 } from '../src/engine/rng.ts';

function member(id: string, over: Partial<PQMemberInit> = {}): PQMemberInit {
  return {
    id,
    name: id,
    role: 'fighter',
    isAI: false,
    maxHp: 40,
    attack: 30,
    strength: 30,
    defence: 30,
    bonuses: { att: 20, str: 20, def: 20 },
    ...over,
  };
}

const strong = (id: string, role: PQRole = 'fighter') =>
  member(id, { role, maxHp: 99, attack: 99, strength: 99, defence: 99, bonuses: { att: 120, str: 120, def: 150 } });

const weak = (id: string, role: PQRole = 'fighter') =>
  member(id, { role, maxHp: 3, attack: 1, strength: 1, defence: 1, bonuses: { att: 0, str: 0, def: 0 } });

function runUntilDone(s: PQState, seed: number, maxTicks = 5000) {
  const rng = mulberry32(seed);
  const events: PQEvent[] = [];
  const phases: PQState['phase'][] = [s.phase];
  let state = s;
  for (let i = 0; i < maxTicks && (state.phase === 'fighting' || state.phase === 'intermission'); i++) {
    const r = pqTick(state, rng);
    state = r.state;
    events.push(...r.events);
    phases.push(state.phase);
  }
  return { state, events, phases };
}

describe('createPQ', () => {
  it('requires 1..4 members', () => {
    expect(() => createPQ([])).toThrow();
    expect(() => createPQ([member('a'), member('b'), member('c'), member('d'), member('e')])).toThrow();
    expect(PQ_MAX_PARTY).toBe(4);
    expect(() => createPQ([member('a')])).not.toThrow();
    expect(() => createPQ([member('a'), member('b'), member('c'), member('d')])).not.toThrow();
  });

  it('starts at stage 0, fighting, members at full hp', () => {
    const s = createPQ([member('a', { maxHp: 33 }), member('b')]);
    expect(s.phase).toBe('fighting');
    expect(s.stage).toBe(0);
    expect(s.bossId).toBe(PQ_STAGES[0].bossId);
    expect(s.bossHp).toBe(s.bossMaxHp);
    expect(s.tick).toBe(0);
    expect(s.members.every((m) => m.alive && m.hp === m.maxHp)).toBe(true);
    expect(s.members[0].hp).toBe(33);
    expect(s.log.length).toBeGreaterThan(0);
  });

  it('more members -> more boss hp', () => {
    let prev = 0;
    for (let n = 1; n <= 4; n++) {
      const s = createPQ(Array.from({ length: n }, (_, i) => member(`m${i}`)));
      expect(s.bossMaxHp).toBeGreaterThan(prev);
      prev = s.bossMaxHp;
    }
  });

  it('stronger party -> tougher boss', () => {
    const w = createPQ([weak('a')]);
    const st = createPQ([strong('a')]);
    expect(st.bossMaxHp).toBeGreaterThan(w.bossMaxHp);
    expect(st.bossMaxHit).toBeGreaterThanOrEqual(w.bossMaxHit);
    expect(st.bossDefRoll).toBeGreaterThan(w.bossDefRoll);
  });

  it('later stages are tougher for the same party', () => {
    const party = [member('a'), member('b')];
    const hp = PQ_STAGES.map((_, i) => scaleBoss(i, party).bossHp);
    expect(hp[1]).toBeGreaterThan(hp[0]);
    expect(hp[2]).toBeGreaterThan(hp[1]);
  });
});

describe('pqTick progression', () => {
  it('strong party clears gatekeeper -> war_shaman -> king_grimgor via intermissions', () => {
    const s = createPQ([strong('a', 'tank'), strong('b'), strong('c'), strong('d', 'healer')]);
    const { state, events, phases } = runUntilDone(s, 1234);
    expect(state.phase).toBe('victory');
    expect(state.stage).toBe(PQ_STAGES.length - 1);
    expect(state.bossId).toBe('king_grimgor');
    expect(state.bossHp).toBe(0);
    const stageEvents = events.filter((e): e is Extract<PQEvent, { kind: 'stage' }> => e.kind === 'stage').map((e) => e.stage);
    expect(stageEvents).toEqual([1, 2]);
    expect(events.filter((e) => e.kind === 'victory')).toHaveLength(1);
    expect(events.some((e) => e.kind === 'defeat')).toBe(false);
    expect(phases.filter((p, i) => p === 'intermission' && phases[i - 1] !== 'intermission')).toHaveLength(2);
  });

  it('intermission lasts PQ_INTERMISSION_TICKS ticks and then loads the next boss', () => {
    const s = createPQ([strong('a'), strong('b')]);
    const rng = mulberry32(5);
    let state = s;
    for (let i = 0; i < 1000 && state.phase === 'fighting'; i++) state = pqTick(state, rng).state;
    expect(state.phase).toBe('intermission');
    expect(state.intermission).toBe(PQ_INTERMISSION_TICKS);
    expect(state.stage).toBe(0);
    for (let i = 1; i < PQ_INTERMISSION_TICKS; i++) {
      const r = pqTick(state, rng);
      expect(r.state.phase).toBe('intermission');
      expect(r.state.tick).toBe(state.tick + 1);
      state = r.state;
    }
    const r = pqTick(state, rng);
    expect(r.state.phase).toBe('fighting');
    expect(r.state.stage).toBe(1);
    expect(r.state.bossId).toBe('war_shaman');
    expect(r.state.bossHp).toBe(r.state.bossMaxHp);
    expect(r.events).toContainEqual({ kind: 'stage', stage: 1 });
  });

  it('revives fallen members and tops up survivors at the end of intermission', () => {
    const s = createPQ([member('a', { maxHp: 40 }), member('b', { maxHp: 41 })]);
    const state: PQState = {
      ...s,
      phase: 'intermission',
      intermission: 1,
      members: [
        { ...s.members[0], hp: 10 },
        { ...s.members[1], hp: 0, alive: false },
      ],
    };
    const r = pqTick(state, mulberry32(1));
    expect(r.state.phase).toBe('fighting');
    expect(r.state.members[0]).toMatchObject({ alive: true, hp: 20 }); // +25% of 40
    expect(r.state.members[1]).toMatchObject({ alive: true, hp: 21 }); // ceil(50% of 41)
  });

  it('survivor top-up never exceeds maxHp', () => {
    const s = createPQ([member('a', { maxHp: 40 })]);
    const state: PQState = { ...s, phase: 'intermission', intermission: 1, members: [{ ...s.members[0], hp: 39 }] };
    expect(pqTick(state, mulberry32(1)).state.members[0].hp).toBe(40);
  });

  it('victory is terminal: further ticks and actions are no-ops', () => {
    const s = createPQ([strong('a'), strong('b'), strong('c')]);
    const { state } = runUntilDone(s, 99);
    expect(state.phase).toBe('victory');
    const r = pqTick(state, mulberry32(1));
    expect(r.state).toBe(state);
    expect(r.events).toEqual([]);
    const a = applyPQAction(state, { type: 'eat', memberId: 'a', amount: 10 });
    expect(a.state).toBe(state);
    expect(a.events).toEqual([]);
  });

  it('weak party is defeated when all members die', () => {
    const s = createPQ([weak('a'), weak('b')]);
    const { state, events } = runUntilDone(s, 4321);
    expect(state.phase).toBe('defeat');
    expect(state.members.every((m) => !m.alive && m.hp === 0)).toBe(true);
    expect(events.filter((e) => e.kind === 'down').map((e) => (e as { target: string }).target).sort()).toEqual(['a', 'b']);
    expect(events.filter((e) => e.kind === 'defeat')).toHaveLength(1);
    const r = pqTick(state, mulberry32(1));
    expect(r.state).toBe(state);
    expect(r.events).toEqual([]);
  });

  it('member hp never goes negative and boss hp stays within [0, max]', () => {
    for (const seed of [1, 2, 3]) {
      const rng = mulberry32(seed);
      let state = createPQ([member('a', { role: 'tank', isAI: true }), member('b'), member('c', { role: 'healer', isAI: true })]);
      for (let i = 0; i < 3000 && (state.phase === 'fighting' || state.phase === 'intermission'); i++) {
        state = pqTick(state, rng).state;
        expect(state.bossHp).toBeGreaterThanOrEqual(0);
        expect(state.bossHp).toBeLessThanOrEqual(state.bossMaxHp);
        for (const m of state.members) {
          expect(m.hp).toBeGreaterThanOrEqual(0);
          expect(m.hp).toBeLessThanOrEqual(m.maxHp);
          if (!m.alive) expect(m.hp).toBe(0);
        }
        expect(state.log.length).toBeLessThanOrEqual(PQ_LOG_SIZE);
      }
      // NOTE: no termination assertion here: this mid-power party can stalemate
      // forever against the War Shaman (its 8%/4-tick heal outpaces party DPS).
    }
  });

  it('does not mutate the input state', () => {
    const s = createPQ([member('a'), member('b', { role: 'healer', isAI: true })]);
    const snap = structuredClone(s);
    const rng = mulberry32(8);
    for (let i = 0; i < 10; i++) pqTick(s, rng);
    expect(s).toEqual(snap);
  });
});

describe('applyPQAction', () => {
  const base = () => createPQ([member('a', { maxHp: 99 }), member('b', { maxHp: 20 })]);
  const withHp = (s: PQState, idx: number, hp: number, alive = true): PQState => {
    const members = s.members.slice();
    members[idx] = { ...members[idx], hp, alive };
    return { ...s, members };
  };

  it('eat heals by the requested amount', () => {
    const s = withHp(base(), 0, 50);
    const r = applyPQAction(s, { type: 'eat', memberId: 'a', amount: 12 });
    expect(r.state.members[0].hp).toBe(62);
    expect(r.events).toEqual([{ kind: 'heal', source: 'a', target: 'a', amount: 12 }]);
    expect(s.members[0].hp).toBe(50); // not mutated
  });

  it('eat is capped at 30 per action', () => {
    const s = withHp(base(), 0, 10);
    expect(applyPQAction(s, { type: 'eat', memberId: 'a', amount: 80 }).state.members[0].hp).toBe(40);
  });

  it('eat is capped at maxHp', () => {
    const s = withHp(base(), 1, 15);
    expect(applyPQAction(s, { type: 'eat', memberId: 'b', amount: 20 }).state.members[1].hp).toBe(20);
  });

  it('negative / fractional amounts never reduce hp', () => {
    const s = withHp(base(), 0, 50);
    expect(applyPQAction(s, { type: 'eat', memberId: 'a', amount: -40 }).state.members[0].hp).toBe(50);
    expect(applyPQAction(s, { type: 'eat', memberId: 'a', amount: 3.9 }).state.members[0].hp).toBe(53);
  });

  it('is ignored for dead or unknown members', () => {
    const s = withHp(base(), 0, 0, false);
    const dead = applyPQAction(s, { type: 'eat', memberId: 'a', amount: 10 });
    expect(dead.state).toBe(s);
    expect(dead.events).toEqual([]);
    const unknown = applyPQAction(s, { type: 'eat', memberId: 'zzz', amount: 10 });
    expect(unknown.state).toBe(s);
  });

  it('is ignored after defeat', () => {
    const s: PQState = { ...withHp(base(), 0, 10), phase: 'defeat' };
    expect(applyPQAction(s, { type: 'eat', memberId: 'a', amount: 10 }).state).toBe(s);
  });
});

describe('AI behaviour', () => {
  it('AI healer heals the most hurt ally', () => {
    const s = createPQ([member('f1', { maxHp: 50 }), member('f2', { maxHp: 50 }), member('h', { role: 'healer', isAI: true, maxHp: 30 })]);
    const members = s.members.slice();
    members[0] = { ...members[0], hp: 20 }; // 40%
    members[1] = { ...members[1], hp: 5 }; // 10% - most hurt
    const r = pqTick({ ...s, members }, mulberry32(3));
    const heal = r.events.find((e) => e.kind === 'heal' && e.source === 'h');
    expect(heal).toEqual({ kind: 'heal', source: 'h', target: 'f2', amount: 2 + Math.floor(50 * 0.2) });
    // healer does not also attack that turn
    expect(r.events.some((e) => e.kind === 'hit' && e.source === 'h')).toBe(false);
  });

  it('AI healer attacks when nobody is hurt', () => {
    const s = createPQ([member('f1'), member('h', { role: 'healer', isAI: true })]);
    const r = pqTick(s, mulberry32(3));
    expect(r.events.some((e) => e.kind === 'heal' && e.source === 'h')).toBe(false);
    expect(r.events.some((e) => e.kind === 'hit' && e.source === 'h' && e.target === BOSS)).toBe(true);
  });

  it('human healer does not auto-heal', () => {
    const s = createPQ([member('f1', { maxHp: 50 }), member('h', { role: 'healer', isAI: false })]);
    const members = s.members.slice();
    members[0] = { ...members[0], hp: 5 };
    const r = pqTick({ ...s, members }, mulberry32(3));
    expect(r.events.some((e) => e.kind === 'heal' && e.source === 'h')).toBe(false);
  });

  it('tank gets targeted far more often than others', () => {
    const rng = mulberry32(2025);
    const party = [weak('tank', 'tank'), weak('f1'), weak('f2'), weak('f3')].map((m) => ({ ...m, maxHp: 1000 }));
    const counts: Record<string, number> = {};
    const N = 4000;
    for (let i = 0; i < N; i++) {
      const r = pqTick(createPQ(party), rng);
      const hit = r.events.find((e) => e.kind === 'hit' && e.source === BOSS) as { target: string } | undefined;
      expect(hit).toBeDefined();
      counts[hit!.target] = (counts[hit!.target] ?? 0) + 1;
    }
    // expected tank share = 0.65 + 0.35/4 ~= 0.74, others ~= 0.09 each
    expect(counts.tank / N).toBeGreaterThan(0.68);
    expect(counts.tank / N).toBeLessThan(0.8);
    for (const id of ['f1', 'f2', 'f3']) {
      expect(counts[id] / N).toBeGreaterThan(0.05);
      expect(counts[id] / N).toBeLessThan(0.13);
    }
  });

  it('tank role has a higher defence roll', () => {
    expect(memberDefenceRoll(member('t', { role: 'tank' }))).toBeGreaterThan(memberDefenceRoll(member('f')));
  });
});

describe('rollPQLoot', () => {
  it('gp is always within 400..1200 and items are valid', () => {
    const rng = mulberry32(31337);
    let minGp = Infinity;
    let maxGp = -Infinity;
    const seen = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const loot = rollPQLoot(rng);
      expect(Number.isInteger(loot.gp)).toBe(true);
      expect(loot.gp).toBeGreaterThanOrEqual(400);
      expect(loot.gp).toBeLessThanOrEqual(1200);
      minGp = Math.min(minGp, loot.gp);
      maxGp = Math.max(maxGp, loot.gp);
      for (const it of loot.items) {
        expect(isItem(it.id)).toBe(true);
        expect(Number.isInteger(it.qty)).toBe(true);
        expect(it.qty).toBeGreaterThanOrEqual(1);
        seen.add(it.id);
      }
    }
    expect(minGp).toBeLessThan(450);
    expect(maxGp).toBeGreaterThan(1150);
    expect(seen.has('goblin_crown')).toBe(true);
  });
});

describe('aiCompanion', () => {
  const ref = member('me', { maxHp: 40, attack: 30, strength: 30, defence: 30, tier: 'steel' });

  it('alan is an AI tank', () => {
    const a = aiCompanion('alan', ref);
    expect(a).toMatchObject({ id: 'ai_alan', role: 'tank', isAI: true, tier: 'steel' });
    expect(a.defence).toBeGreaterThan(ref.defence);
    expect(a.maxHp).toBeGreaterThanOrEqual(ref.maxHp);
    expect(a.bonuses.def).toBeGreaterThan(ref.bonuses.def);
  });

  it('lyra is an AI healer', () => {
    const l = aiCompanion('lyra', ref);
    expect(l).toMatchObject({ id: 'ai_lyra', role: 'healer', isAI: true, tier: 'steel' });
    expect(l.maxHp).toBeLessThanOrEqual(ref.maxHp);
  });

  it('companions have sane minimums for a fresh player', () => {
    const fresh = member('me', { maxHp: 10, attack: 1, strength: 1, defence: 1, bonuses: { att: 0, str: 0, def: 0 } });
    for (const kind of ['alan', 'lyra'] as const) {
      const c = aiCompanion(kind, fresh);
      expect(c.maxHp).toBeGreaterThanOrEqual(10);
      expect(c.attack).toBeGreaterThanOrEqual(5);
      expect(c.strength).toBeGreaterThanOrEqual(1);
      expect(c.defence).toBeGreaterThanOrEqual(1);
    }
    // a party with companions is valid
    expect(() => createPQ([fresh, aiCompanion('alan', fresh), aiCompanion('lyra', fresh)])).not.toThrow();
  });
});

describe('pqShouldAutoEat (regression: no auto-eat after victory)', () => {
  const low = (phase: PQState['phase']): PQState => {
    const s = createPQ([member('a')]);
    return { ...s, phase, members: s.members.map((m) => ({ ...m, hp: 5 })) };
  };

  it('eats only while fighting and below the threshold', () => {
    expect(pqShouldAutoEat(low('fighting'), 'a', true)).toBe(true);
    const healthy = createPQ([member('a')]);
    expect(pqShouldAutoEat(healthy, 'a', true)).toBe(false);
  });

  it('never auto-eats on victory, defeat, intermission or in the lobby', () => {
    expect(pqShouldAutoEat(low('victory'), 'a', true)).toBe(false);
    expect(pqShouldAutoEat(low('defeat'), 'a', true)).toBe(false);
    expect(pqShouldAutoEat(low('intermission'), 'a', true)).toBe(false);
    expect(pqShouldAutoEat(null, 'a', true)).toBe(false);
  });

  it('respects the toggle, unknown members and downed members', () => {
    expect(pqShouldAutoEat(low('fighting'), 'a', false)).toBe(false);
    expect(pqShouldAutoEat(low('fighting'), 'zzz', true)).toBe(false);
    const s = low('fighting');
    const dead = { ...s, members: s.members.map((m) => ({ ...m, hp: 0, alive: false })) };
    expect(pqShouldAutoEat(dead, 'a', true)).toBe(false);
  });

  it('the final winning tick of a real run never triggers auto-eat', () => {
    const rng = mulberry32(3);
    let s = createPQ([strong('a'), strong('b')]);
    let last = s;
    while (s.phase !== 'victory' && s.phase !== 'defeat') {
      last = s;
      s = pqTick(s, rng).state;
    }
    expect(last.phase).not.toBe('victory');
    const hurt = { ...s, members: s.members.map((m) => ({ ...m, hp: 1 })) };
    expect(pqShouldAutoEat(hurt, 'a', true)).toBe(false);
  });
});
