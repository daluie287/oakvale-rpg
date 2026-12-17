import { describe, expect, it } from 'vitest';
import {
  HITPOINTS_START_XP,
  MAX_LEVEL,
  XP_SPEEDUP,
  XP_TABLE,
  combatLevel,
  levelForXp,
  levelProgress,
  xpForLevel,
} from '../src/engine/xp.ts';
import { maxHp, newPlayer, playerCombatLevel, level } from '../src/engine/player.ts';

/** Independent re-implementation of the classic (un-sped-up) curve. */
function classicXpForLevel(lvl: number): number {
  let points = 0;
  for (let l = 1; l < lvl; l++) points += Math.floor(l + 300 * Math.pow(2, l / 7));
  return Math.floor(points / 4);
}

describe('XP table', () => {
  it('has an entry for every level up to the cap', () => {
    expect(XP_TABLE.length).toBe(MAX_LEVEL + 1);
    expect(MAX_LEVEL).toBe(99);
  });

  it('level 1 requires 0 xp', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(levelForXp(0)).toBe(1);
  });

  it('is strictly increasing from level 1 to 99', () => {
    for (let l = 2; l <= MAX_LEVEL; l++) {
      expect(XP_TABLE[l]).toBeGreaterThan(XP_TABLE[l - 1]);
    }
  });

  it('per-level gaps never shrink (curve is convex)', () => {
    for (let l = 3; l <= MAX_LEVEL; l++) {
      expect(XP_TABLE[l] - XP_TABLE[l - 1]).toBeGreaterThanOrEqual(XP_TABLE[l - 1] - XP_TABLE[l - 2] - 1);
    }
  });

  it('is roughly XP_SPEEDUP (3x) faster than the classic curve', () => {
    expect(XP_SPEEDUP).toBe(3);
    expect(classicXpForLevel(99)).toBe(13_034_431);
    const ratio = classicXpForLevel(99) / xpForLevel(99);
    expect(ratio).toBeGreaterThan(2.99);
    expect(ratio).toBeLessThan(3.01);
    for (const l of [10, 30, 50, 70, 92]) {
      expect(classicXpForLevel(l) / xpForLevel(l)).toBeCloseTo(3, 1);
    }
  });
});

describe('xpForLevel / levelForXp', () => {
  it('are inverse at every level boundary', () => {
    for (let l = 1; l <= MAX_LEVEL; l++) {
      expect(levelForXp(xpForLevel(l))).toBe(l);
      if (l > 1) expect(levelForXp(xpForLevel(l) - 1)).toBe(l - 1);
    }
  });

  it('caps at level 99', () => {
    expect(levelForXp(xpForLevel(99))).toBe(99);
    expect(levelForXp(xpForLevel(99) * 10)).toBe(99);
    expect(levelForXp(200_000_000)).toBe(99);
    expect(xpForLevel(150)).toBe(xpForLevel(99));
  });

  it('clamps out-of-range inputs', () => {
    expect(levelForXp(-100)).toBe(1);
    expect(xpForLevel(0)).toBe(0);
    expect(xpForLevel(-5)).toBe(0);
    expect(xpForLevel(5.9)).toBe(xpForLevel(5));
  });

  it('levelForXp is monotonic non-decreasing', () => {
    let prev = 1;
    for (let xp = 0; xp < xpForLevel(99) + 1000; xp += 997) {
      const l = levelForXp(xp);
      expect(l).toBeGreaterThanOrEqual(prev);
      prev = l;
    }
  });
});

describe('levelProgress', () => {
  it('is 0 at a level boundary and 1 at max level', () => {
    expect(levelProgress(0)).toBe(0);
    expect(levelProgress(xpForLevel(20))).toBe(0);
    expect(levelProgress(xpForLevel(99))).toBe(1);
    expect(levelProgress(xpForLevel(99) + 12345)).toBe(1);
  });

  it('is halfway at the midpoint between levels', () => {
    const a = xpForLevel(40);
    const b = xpForLevel(41);
    expect(levelProgress((a + b) / 2)).toBeCloseTo(0.5, 5);
  });

  it('stays within [0, 1) below 99', () => {
    for (let xp = 0; xp < xpForLevel(99); xp += 4999) {
      const p = levelProgress(xp);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(1);
    }
  });
});

describe('Hitpoints', () => {
  it('starts at level 10', () => {
    expect(levelForXp(HITPOINTS_START_XP)).toBe(10);
    expect(HITPOINTS_START_XP).toBe(xpForLevel(10));
    const p = newPlayer('Test', 0);
    expect(level(p, 'hitpoints')).toBe(10);
    expect(maxHp(p)).toBe(10);
    expect(p.hp).toBe(10);
  });
});

describe('combatLevel', () => {
  const formula = (a: number, s: number, d: number, h: number) => Math.floor(0.25 * (d + h) + 0.325 * (a + s));

  it('fresh character is level 3', () => {
    expect(combatLevel(1, 1, 1, 10)).toBe(3);
    expect(playerCombatLevel(newPlayer('Fresh', 0))).toBe(3);
  });

  it('maxed melee character matches the formula (113 without prayer/ranged/magic)', () => {
    expect(combatLevel(99, 99, 99, 99)).toBe(formula(99, 99, 99, 99));
    expect(combatLevel(99, 99, 99, 99)).toBe(113);
  });

  it('matches the formula across a grid', () => {
    for (const a of [1, 20, 60, 99])
      for (const s of [1, 33, 99])
        for (const d of [1, 45, 99])
          for (const h of [10, 50, 99]) expect(combatLevel(a, s, d, h)).toBe(formula(a, s, d, h));
  });

  it('is monotonic in every combat skill', () => {
    for (let l = 1; l < 99; l++) {
      expect(combatLevel(l + 1, 1, 1, 10)).toBeGreaterThanOrEqual(combatLevel(l, 1, 1, 10));
      expect(combatLevel(1, l + 1, 1, 10)).toBeGreaterThanOrEqual(combatLevel(1, l, 1, 10));
      expect(combatLevel(1, 1, l + 1, 10)).toBeGreaterThanOrEqual(combatLevel(1, 1, l, 10));
      expect(combatLevel(1, 1, 1, l + 1)).toBeGreaterThanOrEqual(combatLevel(1, 1, 1, l));
    }
  });
});
