import { describe, expect, it } from 'vitest';
import {
  FISHING_SPOTS,
  GATHER_NODES,
  MAX_BURN,
  RECIPES,
  RECIPE_MAP,
  TREES,
  burnChance,
  cook,
  gather,
  gatherChance,
} from '../src/engine/skilling.ts';
import { addItem, countItem, emptyInventory, freeSlots, type Inventory } from '../src/engine/inventory.ts';
import { isItem } from '../src/engine/items.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';
import { mulberry32, sequenceRng } from '../src/engine/rng.ts';
import { xpForLevel, type SkillId } from '../src/engine/xp.ts';

const SUCCEED = sequenceRng([0]);
const FAIL = sequenceRng([0.9999]);

function player(levels: Partial<Record<SkillId, number>> = {}, inventory: Inventory = emptyInventory()): Player {
  const p = newPlayer('Skiller', 0);
  const xp = { ...p.xp };
  for (const [s, l] of Object.entries(levels) as [SkillId, number][]) xp[s] = xpForLevel(l);
  return { ...p, xp, inventory };
}

describe('data integrity', () => {
  it('all gather products and recipe items exist', () => {
    for (const n of Object.values(GATHER_NODES)) expect(isItem(n.product)).toBe(true);
    for (const r of RECIPES) {
      expect(isItem(r.raw)).toBe(true);
      expect(isItem(r.cooked)).toBe(true);
      expect(r.mastery).toBeGreaterThan(r.level);
    }
  });
});

describe('gatherChance', () => {
  it('is 0 below the required level', () => {
    for (const n of [...TREES, ...FISHING_SPOTS]) {
      if (n.level > 1) expect(gatherChance(n.level - 1, n)).toBe(0);
    }
  });

  it('equals the base chance at the required level', () => {
    for (const n of [...TREES, ...FISHING_SPOTS]) expect(gatherChance(n.level, n)).toBeCloseTo(n.base, 10);
  });

  it('increases with level and is capped at 0.95', () => {
    for (const n of [...TREES, ...FISHING_SPOTS]) {
      let prev = 0;
      for (let l = n.level; l <= 99; l++) {
        const c = gatherChance(l, n);
        expect(c).toBeGreaterThanOrEqual(prev);
        expect(c).toBeLessThanOrEqual(0.95);
        prev = c;
      }
      expect(gatherChance(n.level + 1, n)).toBeGreaterThan(gatherChance(n.level, n));
      expect(gatherChance(99, n)).toBe(0.95);
    }
  });
});

describe('gather', () => {
  it('success adds the product, xp and the stat (woodcutting)', () => {
    const p = player();
    const r = gather(p, 'tree', SUCCEED);
    expect(r.ok).toBe(true);
    expect(r.success).toBe(true);
    expect(countItem(r.player.inventory, 'logs')).toBe(1);
    expect(r.xp).toBe(GATHER_NODES.tree.xp);
    expect(r.player.xp.woodcutting).toBe(p.xp.woodcutting + GATHER_NODES.tree.xp);
    expect(r.player.stats.logsCut).toBe(1);
    expect(r.player.stats.fishCaught).toBe(0);
    expect(r.stop).toBeFalsy();
  });

  it('success adds the product, xp and the stat (fishing)', () => {
    const p = player();
    const r = gather(p, 'shrimp_spot', SUCCEED);
    expect(r.success).toBe(true);
    expect(countItem(r.player.inventory, 'raw_shrimp')).toBe(1);
    expect(r.player.xp.fishing).toBe(GATHER_NODES.shrimp_spot.xp);
    expect(r.player.stats.fishCaught).toBe(1);
  });

  it('failure adds nothing and grants no xp', () => {
    const p = player();
    const r = gather(p, 'tree', FAIL);
    expect(r.ok).toBe(true);
    expect(r.success).toBe(false);
    expect(r.player).toBe(p);
    expect(r.stop).toBeFalsy();
  });

  it('reports a level-up', () => {
    const base = player();
    const p = { ...base, xp: { ...base.xp, woodcutting: xpForLevel(2) - 1 } };
    const r = gather(p, 'tree', SUCCEED);
    expect(r.levelUp).toEqual({ skill: 'woodcutting', level: 2 });
  });

  it('level requirement blocks with stop:true', () => {
    const p = player();
    for (const id of ['oak', 'trout_spot', 'maple']) {
      const r = gather(p, id, SUCCEED);
      expect(r.ok).toBe(false);
      expect(r.stop).toBe(true);
      expect(r.player).toBe(p);
    }
    expect(gather(player({ woodcutting: 10 }), 'oak', SUCCEED).success).toBe(true);
  });

  it('full inventory blocks with stop:true', () => {
    const p = player({}, addItem(emptyInventory(), 'bones', 1).inv);
    const full = { ...p, inventory: addItem(p.inventory, 'logs', 27).inv };
    expect(freeSlots(full.inventory)).toBe(0);
    const r = gather(full, 'tree', SUCCEED);
    expect(r.ok).toBe(false);
    expect(r.success).toBe(false);
    expect(r.stop).toBe(true);
    expect(r.player).toBe(full);
  });

  it('unknown node blocks with stop:true', () => {
    const p = player();
    const r = gather(p, 'nope', SUCCEED);
    expect(r).toMatchObject({ ok: false, stop: true });
  });

  it('success rate converges to gatherChance', () => {
    const rng = mulberry32(11);
    let p = player();
    let successes = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      const r = gather({ ...p, inventory: emptyInventory() }, 'tree', rng);
      if (r.success) successes++;
      p = { ...p, xp: { ...p.xp, woodcutting: 0 } };
    }
    expect(successes / N).toBeGreaterThan(GATHER_NODES.tree.base - 0.04);
    expect(successes / N).toBeLessThan(GATHER_NODES.tree.base + 0.04);
  });
});

describe('burnChance', () => {
  it('is 1 below the required level', () => {
    for (const r of RECIPES) if (r.level > 1) expect(burnChance(r.level - 1, r)).toBe(1);
  });

  it('is 60% at the required level', () => {
    for (const r of RECIPES) expect(burnChance(r.level, r)).toBeCloseTo(MAX_BURN, 10);
    expect(MAX_BURN).toBe(0.6);
  });

  it('strictly decreases between level and mastery', () => {
    for (const r of RECIPES) {
      for (let l = r.level + 1; l <= r.mastery; l++) expect(burnChance(l, r)).toBeLessThan(burnChance(l - 1, r));
    }
  });

  it('is 0 at and after mastery', () => {
    for (const r of RECIPES) {
      expect(burnChance(r.mastery, r)).toBe(0);
      expect(burnChance(99, r)).toBe(0);
    }
  });
});

describe('cook', () => {
  it('success path: cooked item, xp, stat, consumes exactly one raw', () => {
    const p = player({}, addItem(emptyInventory(), 'raw_shrimp', 3).inv);
    const r = cook(p, 'raw_shrimp', sequenceRng([0.99]));
    expect(r.ok).toBe(true);
    expect(r.success).toBe(true);
    expect(countItem(r.player.inventory, 'raw_shrimp')).toBe(2);
    expect(countItem(r.player.inventory, 'shrimp')).toBe(1);
    expect(countItem(r.player.inventory, 'burnt_food')).toBe(0);
    expect(r.xp).toBe(RECIPE_MAP.raw_shrimp.xp);
    expect(r.player.xp.cooking).toBe(RECIPE_MAP.raw_shrimp.xp);
    expect(r.player.stats.itemsCooked).toBe(1);
  });

  it('burn path: burnt food, no xp, stat still counts, consumes exactly one raw', () => {
    const p = player({}, addItem(emptyInventory(), 'raw_shrimp', 3).inv);
    const r = cook(p, 'raw_shrimp', sequenceRng([0]));
    expect(r.ok).toBe(true);
    expect(r.success).toBe(false);
    expect(countItem(r.player.inventory, 'raw_shrimp')).toBe(2);
    expect(countItem(r.player.inventory, 'shrimp')).toBe(0);
    expect(countItem(r.player.inventory, 'burnt_food')).toBe(1);
    expect(r.player.xp.cooking).toBe(0);
    expect(r.player.stats.itemsCooked).toBe(1);
  });

  it('never burns at mastery', () => {
    const p = player({ cooking: 30 }, addItem(emptyInventory(), 'raw_shrimp', 1).inv);
    const r = cook(p, 'raw_shrimp', sequenceRng([0]));
    expect(r.success).toBe(true);
  });

  it('never needs a free slot (full bag of raw food)', () => {
    const p = player({}, addItem(emptyInventory(), 'raw_shrimp', 28).inv);
    expect(freeSlots(p.inventory)).toBe(0);
    const rng = mulberry32(5);
    let cur = p;
    for (let i = 0; i < 28; i++) {
      const r = cook(cur, 'raw_shrimp', rng);
      expect(r.ok).toBe(true);
      cur = r.player;
      expect(freeSlots(cur.inventory)).toBe(0);
      expect(countItem(cur.inventory, 'raw_shrimp')).toBe(27 - i);
      expect(countItem(cur.inventory, 'shrimp') + countItem(cur.inventory, 'burnt_food')).toBe(i + 1);
    }
    const done = cook(cur, 'raw_shrimp', rng);
    expect(done).toMatchObject({ ok: false, stop: true });
  });

  it('level requirement blocks with stop:true and consumes nothing', () => {
    const p = player({}, addItem(emptyInventory(), 'raw_trout', 1).inv);
    const r = cook(p, 'raw_trout', SUCCEED);
    expect(r).toMatchObject({ ok: false, success: false, stop: true });
    expect(r.player).toBe(p);
  });

  it('nothing to cook / uncookable item blocks with stop:true', () => {
    const p = player({}, addItem(emptyInventory(), 'logs', 1).inv);
    expect(cook(p, 'raw_shrimp', SUCCEED)).toMatchObject({ ok: false, stop: true });
    expect(cook(p, 'logs', SUCCEED)).toMatchObject({ ok: false, stop: true });
  });

  it('does not mutate the input player', () => {
    const p = player({}, addItem(emptyInventory(), 'raw_beef', 2).inv);
    const snap = structuredClone(p);
    cook(p, 'raw_beef', sequenceRng([0.99]));
    cook(p, 'raw_beef', sequenceRng([0]));
    expect(p).toEqual(snap);
  });
});
