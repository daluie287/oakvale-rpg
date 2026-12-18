import { describe, expect, it } from 'vitest';
import {
  AUTO_EAT_THRESHOLD,
  XP_PER_DAMAGE,
  attackRoll,
  combatTick,
  defenceRoll,
  eatAt,
  firstFoodSlot,
  flee,
  hitChance,
  maxHit,
  playerMelee,
  startEncounter,
  type CombatEvent,
  type Encounter,
  type MeleeStats,
} from '../src/engine/combat.ts';
import { addItem, countItem, emptyInventory, type Inventory } from '../src/engine/inventory.ts';
import { getMonster } from '../src/engine/monsters.ts';
import { maxHp, newPlayer, type CombatStyle, type Player } from '../src/engine/player.ts';
import { mulberry32, sequenceRng } from '../src/engine/rng.ts';
import { xpForLevel, type SkillId } from '../src/engine/xp.ts';

// rng consumption order in combatTick:
//   player accuracy roll, [player damage roll if hit], [loot rolls if kill] |
//   monster accuracy roll, [monster damage roll if hit]
const HIT = 0; // always below any positive accuracy
const MAX = 0.999; // randInt(.., 0, max) -> max
const MISS = 0.999; // above any accuracy < 0.999

function withLevels(p: Player, levels: Partial<Record<SkillId, number>>): Player {
  const xp = { ...p.xp };
  for (const [s, l] of Object.entries(levels) as [SkillId, number][]) xp[s] = xpForLevel(l);
  return { ...p, xp };
}

function fighter(style: CombatStyle = 'accurate', levels: Partial<Record<SkillId, number>> = {}): Player {
  return { ...withLevels(newPlayer('Hero', 0), levels), combatStyle: style };
}

function stats(over: Partial<MeleeStats> = {}): MeleeStats {
  return { attack: 1, strength: 1, defence: 1, bonuses: { att: 0, str: 0, def: 0 }, style: 'accurate', ...over };
}

const ofKind = <K extends CombatEvent['kind']>(events: CombatEvent[], kind: K) =>
  events.filter((e): e is Extract<CombatEvent, { kind: K }> => e.kind === kind);

describe('hitChance', () => {
  it('uses the attacker-favoured branch when attack > defence', () => {
    expect(hitChance(100, 50)).toBeCloseTo(1 - 52 / (2 * 101), 10);
  });

  it('uses the defender-favoured branch when attack <= defence', () => {
    expect(hitChance(50, 100)).toBeCloseTo(50 / (2 * 101), 10);
    expect(hitChance(80, 80)).toBeCloseTo(80 / (2 * 81), 10);
  });

  it('is always within [0, 1)', () => {
    const rng = mulberry32(1);
    for (let i = 0; i < 2000; i++) {
      const a = Math.floor(rng() * 50000);
      const d = Math.floor(rng() * 50000);
      const c = hitChance(a, d);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThan(1);
    }
    expect(hitChance(0, 1000)).toBe(0);
  });

  it('increases with attack roll and decreases with defence roll', () => {
    let prev = -1;
    for (let a = 0; a <= 20000; a += 500) {
      const c = hitChance(a, 5000);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
    prev = 2;
    for (let d = 0; d <= 20000; d += 500) {
      const c = hitChance(5000, d);
      expect(c).toBeLessThanOrEqual(prev);
      prev = c;
    }
  });
});

describe('melee formulas', () => {
  it('maxHit is at least 1 and grows with strength', () => {
    let prev = 0;
    for (let s = 1; s <= 99; s++) {
      const m = maxHit(stats({ strength: s }));
      expect(m).toBeGreaterThanOrEqual(Math.max(1, prev));
      prev = m;
    }
    expect(maxHit(stats({ strength: 99 }))).toBeGreaterThan(maxHit(stats({ strength: 1 })));
  });

  it('maxHit grows with strength bonus', () => {
    const lo = maxHit(stats({ strength: 50 }));
    const hi = maxHit(stats({ strength: 50, bonuses: { att: 0, str: 60, def: 0 } }));
    expect(hi).toBeGreaterThan(lo);
  });

  it('aggressive style never lowers and sometimes raises max hit', () => {
    let raisedSomewhere = false;
    for (let s = 1; s <= 99; s++) {
      const acc = maxHit(stats({ strength: s, style: 'accurate' }));
      const agg = maxHit(stats({ strength: s, style: 'aggressive' }));
      expect(agg).toBeGreaterThanOrEqual(acc);
      if (agg > acc) raisedSomewhere = true;
    }
    expect(raisedSomewhere).toBe(true);
  });

  it('accurate style boosts attack roll', () => {
    expect(attackRoll(stats({ attack: 30, style: 'accurate' }))).toBeGreaterThan(attackRoll(stats({ attack: 30, style: 'aggressive' })));
    expect(attackRoll(stats({ attack: 30, style: 'accurate' }))).toBeGreaterThan(attackRoll(stats({ attack: 30, style: 'defensive' })));
    expect(attackRoll(stats({ attack: 30, bonuses: { att: 20, str: 0, def: 0 } }))).toBeGreaterThan(attackRoll(stats({ attack: 30 })));
  });

  it('defensive style boosts defence roll', () => {
    expect(defenceRoll(stats({ defence: 30, style: 'defensive' }))).toBeGreaterThan(defenceRoll(stats({ defence: 30, style: 'accurate' })));
    expect(defenceRoll(stats({ defence: 30, style: 'defensive' }))).toBeGreaterThan(defenceRoll(stats({ defence: 30, style: 'aggressive' })));
    expect(defenceRoll(stats({ defence: 30, bonuses: { att: 0, str: 0, def: 30 } }))).toBeGreaterThan(defenceRoll(stats({ defence: 30 })));
  });

  it('playerMelee reflects levels, gear and style', () => {
    const p = { ...fighter('aggressive', { attack: 20, strength: 30, defence: 40 }), equipment: { weapon: 'iron_weapon' } };
    const s = playerMelee(p);
    expect(s).toMatchObject({ attack: 20, strength: 30, defence: 40, style: 'aggressive' });
    expect(s.bonuses.att).toBeGreaterThan(0);
  });
});

describe('combatTick: player hits', () => {
  const styleSkill: [CombatStyle, SkillId][] = [
    ['accurate', 'attack'],
    ['aggressive', 'strength'],
    ['defensive', 'defence'],
  ];

  for (const [style, skill] of styleSkill) {
    it(`${style} red hit awards ${skill} xp at ${XP_PER_DAMAGE}/dmg plus hitpoints xp`, () => {
      const p = fighter(style, { attack: 20, strength: 20, defence: 20 });
      const enc = startEncounter('cow');
      const r = combatTick(p, enc, sequenceRng([HIT, MAX, MISS, MISS]));
      const dmg = enc.monsterHp - r.encounter.monsterHp;
      expect(dmg).toBeGreaterThan(0);
      expect(r.encounter.status).toBe('fighting');
      expect(r.player.xp[skill] - p.xp[skill]).toBe(dmg * XP_PER_DAMAGE);
      expect(r.player.xp.hitpoints).toBeGreaterThan(p.xp.hitpoints);
      expect(r.player.xp.hitpoints - p.xp.hitpoints).toBeCloseTo((dmg * 4) / 3, 1);
      for (const other of ['attack', 'strength', 'defence'] as SkillId[]) {
        if (other !== skill) expect(r.player.xp[other]).toBe(p.xp[other]);
      }
      expect(ofKind(r.events, 'xp').map((e) => e.skill).sort()).toEqual([skill, 'hitpoints'].sort());
      expect(ofKind(r.events, 'hit')[0]).toEqual({ kind: 'hit', target: 'monster', amount: dmg, style: 'melee', relation: 'neutral' });
      expect(r.encounter.ticks).toBe(1);
    });
  }

  it('miss gives no xp and no damage', () => {
    const p = fighter('accurate', { attack: 20, strength: 20 });
    const enc = startEncounter('cow');
    const r = combatTick(p, enc, sequenceRng([MISS, MISS]));
    expect(r.encounter.monsterHp).toBe(enc.monsterHp);
    expect(r.player.xp).toEqual(p.xp);
    expect(ofKind(r.events, 'xp')).toHaveLength(0);
  });

  it('a successful accuracy roll that rolls 0 damage also gives no xp', () => {
    const p = fighter();
    const enc = startEncounter('cow');
    const r = combatTick(p, enc, sequenceRng([HIT, 0, MISS]));
    expect(r.encounter.monsterHp).toBe(enc.monsterHp);
    expect(r.player.xp).toEqual(p.xp);
  });

  it('emits a level-up event when a hit crosses a level boundary', () => {
    const base = fighter('accurate', { strength: 30 });
    const p = { ...base, xp: { ...base.xp, attack: xpForLevel(2) - 1 } };
    const r = combatTick(p, startEncounter('cow'), sequenceRng([HIT, MAX, MISS]));
    expect(ofKind(r.events, 'levelup')).toContainEqual({ kind: 'levelup', skill: 'attack', level: 2 });
  });

  it('hitpoints level-up heals 1', () => {
    const base = fighter('accurate', { strength: 30 });
    const p = { ...base, hp: 5, xp: { ...base.xp, hitpoints: xpForLevel(11) - 1 } };
    const r = combatTick(p, startEncounter('cow'), sequenceRng([HIT, MAX, MISS]));
    expect(ofKind(r.events, 'levelup')).toContainEqual({ kind: 'levelup', skill: 'hitpoints', level: 11 });
    expect(r.player.hp).toBe(6);
    expect(maxHp(r.player)).toBe(11);
  });

  it('damage is capped at the monster remaining hp', () => {
    const p = fighter('aggressive', { attack: 99, strength: 99 });
    const r = combatTick(p, startEncounter('chicken'), mulberry32(3));
    for (const e of ofKind(r.events, 'hit')) if (e.target === 'monster') expect(e.amount).toBeLessThanOrEqual(getMonster('chicken').hp);
  });
});

describe('combatTick: kills and loot', () => {
  function killChicken(p: Player, seed = 7) {
    // HIT/MAX guarantees the kill (strong player), remaining rolls come from mulberry32.
    const tail = mulberry32(seed);
    const head = [HIT, MAX];
    let i = 0;
    const rng = () => (i < head.length ? head[i++] : tail());
    return combatTick(p, startEncounter('chicken'), rng);
  }

  it('kill -> won, kill event, loot added, gp added, kill stat incremented', () => {
    const p = fighter('aggressive', { attack: 60, strength: 60 });
    const r = killChicken(p);
    expect(r.encounter.status).toBe('won');
    expect(r.encounter.monsterHp).toBe(0);
    expect(ofKind(r.events, 'kill')).toEqual([{ kind: 'kill', monsterId: 'chicken' }]);
    const [loot] = ofKind(r.events, 'loot');
    expect(loot).toBeDefined();
    expect(loot.lost).toEqual([]);
    expect(loot.gp).toBeGreaterThanOrEqual(0);
    expect(loot.gp).toBeLessThanOrEqual(3);
    expect(r.player.gp).toBe(p.gp + loot.gp);
    // feathers + bones always drop
    expect(loot.items.map((i) => i.id)).toEqual(expect.arrayContaining(['feathers', 'bones']));
    for (const it of loot.items) {
      expect(countItem(r.player.inventory, it.id) - countItem(p.inventory, it.id)).toBe(it.qty);
    }
    expect(r.player.stats.kills.chicken).toBe(1);
    // monster does not swing back after dying
    expect(ofKind(r.events, 'hit').filter((e) => e.target === 'player')).toHaveLength(0);
  });

  it('kill counts accumulate', () => {
    const p0 = fighter('aggressive', { attack: 60, strength: 60 });
    const p1 = killChicken(p0, 1).player;
    const p2 = killChicken(p1, 2).player;
    expect(p2.stats.kills.chicken).toBe(2);
  });

  it('full inventory -> overflow drops to the ground (nothing destroyed, nothing duplicated)', () => {
    let inv: Inventory = emptyInventory();
    inv = addItem(inv, 'logs', 28).inv;
    const p = { ...fighter('aggressive', { attack: 60, strength: 60 }), inventory: inv };
    const r = killChicken(p);
    expect(r.encounter.status).toBe('won');
    const [loot] = ofKind(r.events, 'loot');
    expect(loot.items).toEqual([]);
    expect(loot.lost.length).toBeGreaterThan(0);
    expect(loot.lost.map((l) => l.id)).toEqual(expect.arrayContaining(['feathers', 'bones']));
    expect(loot.ground).toEqual(loot.lost); // exactly the leftover goes to the ground
    expect(r.player.inventory).toEqual(p.inventory);
    expect(r.player.gp).toBe(p.gp + loot.gp);
    expect(ofKind(r.events, 'log').some((e) => /full/i.test(e.text))).toBe(true);
  });

  it('full inventory still stacks loot onto an existing stack', () => {
    let inv: Inventory = emptyInventory();
    inv = addItem(inv, 'feathers', 5).inv;
    inv = addItem(inv, 'logs', 27).inv;
    const p = { ...fighter('aggressive', { attack: 60, strength: 60 }), inventory: inv };
    const r = killChicken(p);
    const [loot] = ofKind(r.events, 'loot');
    expect(loot.items.map((i) => i.id)).toContain('feathers');
    expect(loot.lost.map((i) => i.id)).toContain('bones');
    expect(countItem(r.player.inventory, 'feathers')).toBeGreaterThan(5);
  });
});

describe('combatTick: eating', () => {
  it('auto-eats below 40% hp, consuming food and healing', () => {
    const p = { ...fighter(), hp: 3 };
    expect(p.hp).toBeLessThan(maxHp(p) * AUTO_EAT_THRESHOLD);
    const shrimpBefore = countItem(p.inventory, 'shrimp');
    const r = combatTick(p, startEncounter('cow'), sequenceRng([MISS, MISS]));
    const [heal] = ofKind(r.events, 'heal');
    expect(heal).toEqual({ kind: 'heal', amount: 3, item: 'shrimp' });
    expect(r.player.hp).toBe(6);
    expect(countItem(r.player.inventory, 'shrimp')).toBe(shrimpBefore - 1);
  });

  it('auto-eats after taking a hit that drops hp below threshold', () => {
    const p = { ...fighter(), hp: 4 }; // exactly 40%: not below
    const r = combatTick(p, startEncounter('cow'), sequenceRng([MISS, HIT, MAX]));
    // cow maxHit 1 -> hp 3, then eats shrimp (+3)
    expect(ofKind(r.events, 'hit').find((e) => e.target === 'player')?.amount).toBe(1);
    expect(ofKind(r.events, 'heal')).toHaveLength(1);
    expect(r.player.hp).toBe(6);
  });

  it('does not eat at or above the threshold', () => {
    const p = { ...fighter(), hp: 4 };
    const r = combatTick(p, startEncounter('cow'), sequenceRng([MISS, MISS]));
    expect(ofKind(r.events, 'heal')).toHaveLength(0);
    expect(r.player.inventory).toEqual(p.inventory);
  });

  it('autoEat off -> never eats', () => {
    const p = { ...fighter(), hp: 2, autoEat: false };
    const r = combatTick(p, startEncounter('cow'), sequenceRng([MISS, MISS]));
    expect(ofKind(r.events, 'heal')).toHaveLength(0);
    expect(r.player.hp).toBe(2);
    expect(r.player.inventory).toEqual(p.inventory);
  });

  it('no food -> no eating', () => {
    const p = { ...fighter(), hp: 2, inventory: emptyInventory() };
    const r = combatTick(p, startEncounter('cow'), sequenceRng([MISS, MISS]));
    expect(ofKind(r.events, 'heal')).toHaveLength(0);
  });

  it('eatAt heals, capped at max hp, and removes exactly one food', () => {
    const p = { ...fighter(), hp: 9 };
    const slot = firstFoodSlot(p);
    expect(slot).toBeGreaterThanOrEqual(0);
    const id = p.inventory[slot]!.id;
    const r = eatAt(p, slot);
    expect(r.item).toBe(id);
    expect(r.healed).toBe(1);
    expect(r.player.hp).toBe(10);
    expect(countItem(r.player.inventory, id)).toBe(countItem(p.inventory, id) - 1);
    // input not mutated
    expect(p.hp).toBe(9);
    expect(p.inventory[slot]).not.toBeNull();
  });

  it('eatAt ignores empty and non-food slots', () => {
    const p = { ...fighter(), hp: 5 };
    const weaponSlot = p.inventory.findIndex((s) => s?.id === 'bronze_weapon');
    expect(eatAt(p, weaponSlot)).toEqual({ player: p, healed: 0, item: null });
    const empty = p.inventory.indexOf(null);
    expect(eatAt(p, empty)).toEqual({ player: p, healed: 0, item: null });
  });
});

describe('combatTick: death', () => {
  it('death -> respawn at full hp, deaths+1, status lost, items kept', () => {
    const p = { ...fighter(), hp: 1 };
    const enc = startEncounter('cow');
    const r = combatTick(p, enc, sequenceRng([MISS, HIT, MAX]));
    expect(ofKind(r.events, 'death')).toHaveLength(1);
    expect(r.encounter.status).toBe('lost');
    expect(r.player.hp).toBe(maxHp(p));
    expect(r.player.stats.deaths).toBe(p.stats.deaths + 1);
    expect(r.player.inventory).toEqual(p.inventory);
    expect(r.player.gp).toBe(p.gp);
    expect(r.player.equipment).toEqual(p.equipment);
    // no auto-eat during death
    expect(ofKind(r.events, 'heal')).toHaveLength(0);
  });

  it('a long fight against a much stronger monster always ends in death, never negative hp', () => {
    let p = { ...fighter(), autoEat: false };
    let enc: Encounter = startEncounter('emberfang');
    const rng = mulberry32(42);
    for (let i = 0; i < 500 && enc.status === 'fighting'; i++) {
      const r = combatTick(p, enc, rng);
      p = r.player;
      enc = r.encounter;
      expect(p.hp).toBeGreaterThan(0);
    }
    expect(enc.status).toBe('lost');
    expect(p.stats.deaths).toBe(1);
  });
});

describe('encounter state', () => {
  it('startEncounter uses the monster hp', () => {
    expect(startEncounter('goblin')).toEqual({ monsterId: 'goblin', monsterHp: getMonster('goblin').hp, status: 'fighting', ticks: 0 });
    expect(() => startEncounter('not_a_monster')).toThrow();
  });

  it('flee only works while fighting', () => {
    const enc = startEncounter('cow');
    expect(flee(enc).status).toBe('fled');
    const won: Encounter = { ...enc, status: 'won' };
    expect(flee(won)).toBe(won);
  });

  it('combatTick is a no-op once the encounter is over', () => {
    const p = fighter();
    for (const status of ['won', 'lost', 'fled'] as const) {
      const enc: Encounter = { ...startEncounter('cow'), status };
      const r = combatTick(p, enc, mulberry32(1));
      expect(r.player).toBe(p);
      expect(r.encounter).toBe(enc);
      expect(r.events).toEqual([]);
    }
  });

  it('never mutates the input player or encounter', () => {
    const p = fighter('aggressive', { attack: 40, strength: 40 });
    const snapP = structuredClone(p);
    const enc = startEncounter('goblin');
    const snapE = structuredClone(enc);
    const rng = mulberry32(9);
    for (let i = 0; i < 20; i++) combatTick(p, enc, rng);
    expect(p).toEqual(snapP);
    expect(enc).toEqual(snapE);
  });

  it('a strong player eventually wins a fight with a seeded rng', () => {
    let p = fighter('aggressive', { attack: 50, strength: 50, defence: 50, hitpoints: 50 });
    p = { ...p, hp: maxHp(p) };
    let enc: Encounter = startEncounter('goblin');
    const rng = mulberry32(2024);
    for (let i = 0; i < 200 && enc.status === 'fighting'; i++) {
      const r = combatTick(p, enc, rng);
      p = r.player;
      enc = r.encounter;
    }
    expect(enc.status).toBe('won');
    expect(p.stats.kills.goblin).toBe(1);
  });
});
