import { describe, expect, it } from 'vitest';
import { addItem, countItem, emptyInventory, INVENTORY_SIZE } from '../src/engine/inventory.ts';
import { getItem, isItem, TIER_INFO, TIERS } from '../src/engine/items.ts';
import { newPlayer, sanitizePlayer, type Player } from '../src/engine/player.ts';
import {
  canForge, canSmelt, FORGE_RECIPES, forgeOnce, FORGE_MAP, SMELT_MAP, SMELT_RECIPES, smeltOnce,
} from '../src/engine/smithing.ts';
import { levelForXp, SKILL_NAMES, SKILLS, xpForLevel } from '../src/engine/xp.ts';
import { mulberry32 } from '../src/engine/rng.ts';

function smith(lvl: number, items: Record<string, number> = {}): Player {
  const p = newPlayer('Smith', 0);
  p.xp.smithing = xpForLevel(lvl);
  let inv = emptyInventory();
  for (const [id, n] of Object.entries(items)) inv = addItem(inv, id, n).inv;
  p.inventory = inv;
  return p;
}

/** Every item the player owns (bag + bank + worn), as id → count. */
function holdings(p: Player): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of p.inventory) if (s) out[s.id] = (out[s.id] ?? 0) + s.qty;
  for (const [id, q] of Object.entries(p.bank)) out[id] = (out[id] ?? 0) + q;
  for (const id of Object.values(p.equipment)) if (id) out[id] = (out[id] ?? 0) + 1;
  return out;
}

describe('Smithing skill', () => {
  it('is the 10th skill and old saves migrate to 0 XP', () => {
    expect(SKILLS[9]).toBe('smithing');
    expect(SKILL_NAMES.smithing).toBe('Smithing');
    const s = sanitizePlayer({ version: 3, name: 'Old', xp: { attack: xpForLevel(20) }, gp: 900, stats: { itemsCooked: 4 } })!;
    expect(s.version).toBe(4);
    expect(s.xp.smithing).toBe(0);
    expect(s.stats.itemsSmithed).toBe(0);
    expect(s.gp).toBe(900);
    expect(s.stats.itemsCooked).toBe(4);
  });
});

describe('bars', () => {
  const SPEC: [string, number, number, Record<string, number>, number][] = [
    ['bronze_bar', 1, 50, { copper_ore: 1 }, 18],
    ['iron_bar', 15, 110, { iron_ore: 1 }, 35],
    ['steel_bar', 30, 240, { iron_ore: 1, coal: 1 }, 60],
    ['mithril_bar', 45, 460, { mithril_ore: 1, coal: 1 }, 95],
    ['adamant_bar', 60, 850, { adamantite_ore: 1, coal: 2 }, 140],
    ['rune_bar', 75, 1600, { runite_ore: 1, coal: 2 }, 210],
  ];

  it.each(SPEC)('%s: Lv %i, %i GP, inputs and XP', (id, lvl, value, inputs, xp) => {
    const def = getItem(id);
    expect(def).toMatchObject({ kind: 'bar', stackable: false, icon: 'bar', value });
    expect(def.color).toBe(TIER_INFO[def.tier!].color);
    const r = SMELT_MAP[id];
    expect(r.level).toBe(lvl);
    expect(r.xp).toBe(xp);
    expect(Object.fromEntries(r.inputs.map((i) => [i.id, i.qty]))).toEqual(inputs);
  });

  it('there is one smelt recipe per tier', () => {
    expect(SMELT_RECIPES.map((r) => r.tier)).toEqual([...TIERS]);
  });
});

describe('smelting', () => {
  it('turns ores into a bar, awards XP and counts itemsSmithed', () => {
    const p = smith(30, { iron_ore: 2, coal: 3 });
    const r = smeltOnce(p, 'steel_bar');
    expect(r.ok, r.message).toBe(true);
    expect(r.product).toBe('steel_bar');
    expect(countItem(r.player.inventory, 'steel_bar')).toBe(1);
    expect(countItem(r.player.inventory, 'iron_ore')).toBe(1);
    expect(countItem(r.player.inventory, 'coal')).toBe(2);
    expect(r.player.xp.smithing).toBe(p.xp.smithing + 60);
    expect(r.player.stats.itemsSmithed).toBe(1);
    expect(p.inventory).toEqual(smith(30, { iron_ore: 2, coal: 3 }).inventory); // input not mutated
  });

  it('rune bars need 2 coal', () => {
    const p = smith(75, { runite_ore: 1, coal: 1 });
    expect(canSmelt(p, 'rune_bar')).toEqual({ ok: false, reason: 'You need 2 × Coal in your bag.' });
    const ok = smeltOnce({ ...p, inventory: addItem(p.inventory, 'coal', 1).inv }, 'rune_bar');
    expect(ok.ok).toBe(true);
    expect(countItem(ok.player.inventory, 'coal')).toBe(0);
    expect(countItem(ok.player.inventory, 'runite_ore')).toBe(0);
  });

  it('checks the Smithing level and the inputs, and never changes the player on failure', () => {
    const p = smith(14, { iron_ore: 5 });
    const r = smeltOnce(p, 'iron_bar');
    expect(r).toMatchObject({ ok: false, message: 'You need Smithing level 15.' });
    expect(r.player).toBe(p);
    expect(smeltOnce(smith(99), 'bronze_bar').ok).toBe(false);
    expect(smeltOnce(p, 'unknown_bar').ok).toBe(false);
    expect(smeltOnce(p, '__proto__').ok).toBe(false);
    expect(canSmelt(p, 'constructor').ok).toBe(false);
  });

  it('works with a completely full bag (the ore frees its slot)', () => {
    const p = smith(1, { copper_ore: INVENTORY_SIZE });
    const r = smeltOnce(p, 'bronze_bar');
    expect(r.ok).toBe(true);
    expect(countItem(r.player.inventory, 'bronze_bar')).toBe(1);
    expect(countItem(r.player.inventory, 'copper_ore')).toBe(INVENTORY_SIZE - 1);
  });

  it('only uses ores from the bag, never the bank', () => {
    const p = { ...smith(1), bank: { copper_ore: 10 } };
    expect(smeltOnce(p, 'bronze_bar').ok).toBe(false);
  });

  it('level-ups are reported', () => {
    const p = smith(1, { copper_ore: 1 });
    p.xp.smithing = xpForLevel(2) - 1;
    expect(smeltOnce(p, 'bronze_bar').levelUp).toEqual({ skill: 'smithing', level: 2 });
  });
});

describe('forging', () => {
  it('has helm, shield, sword, platelegs, platebody for every tier and pickaxes where they exist', () => {
    for (const tier of TIERS) {
      for (const piece of ['weapon', 'helm', 'shield', 'legs', 'body']) expect(FORGE_MAP[`${tier}_${piece}`], `${tier}_${piece}`).toBeDefined();
    }
    for (const id of ['bronze_pickaxe', 'iron_pickaxe', 'steel_pickaxe', 'mithril_pickaxe', 'rune_pickaxe']) expect(FORGE_MAP[id]).toBeDefined();
    for (const r of FORGE_RECIPES) {
      expect(isItem(r.id)).toBe(true);
      expect(r.bars).toBeGreaterThanOrEqual(1);
      expect(r.bars).toBeLessThanOrEqual(3);
      expect(r.level).toBeGreaterThanOrEqual(SMELT_MAP[r.bar].level);
      expect(r.level).toBeLessThanOrEqual(99);
      expect(r.xp).toBeGreaterThan(SMELT_MAP[r.bar].xp); // generous
    }
    expect(FORGE_MAP.rune_body.bars).toBe(3);
    expect(FORGE_MAP.bronze_weapon.bars).toBe(1);
  });

  it('forges bars into gear atomically', () => {
    const p = smith(99, { rune_bar: 4 });
    const r = forgeOnce(p, 'rune_body');
    expect(r.ok, r.message).toBe(true);
    expect(countItem(r.player.inventory, 'rune_bar')).toBe(1);
    expect(countItem(r.player.inventory, 'rune_body')).toBe(1);
    expect(r.player.xp.smithing).toBe(p.xp.smithing + FORGE_MAP.rune_body.xp);
    expect(r.player.stats.itemsSmithed).toBe(1);
    expect(r.message).toContain('Runite Platebody');
  });

  it('forges pickaxes that are used for Mining', () => {
    const r = forgeOnce(smith(20, { iron_bar: 2 }), 'iron_pickaxe');
    expect(r.ok).toBe(true);
    expect(countItem(r.player.inventory, 'iron_pickaxe')).toBe(1);
    expect(countItem(r.player.inventory, 'iron_bar')).toBe(0);
  });

  it('rejects missing bars / low level / unknown recipes without changing anything', () => {
    const p = smith(99, { rune_bar: 2 });
    const short = forgeOnce(p, 'rune_body');
    expect(short).toMatchObject({ ok: false, message: 'You need 3 × Rune Bar in your bag.' });
    expect(short.player).toBe(p);
    const low = smith(10, { iron_bar: 3 });
    expect(canForge(low, 'iron_body')).toEqual({ ok: false, reason: `You need Smithing level ${FORGE_MAP.iron_body.level}.` });
    expect(forgeOnce(low, 'iron_body').player).toBe(low);
    expect(forgeOnce(p, 'adamant_pickaxe').ok).toBe(false);
    expect(forgeOnce(p, 'shrimp').ok).toBe(false);
    expect(forgeOnce(p, 'hasOwnProperty').ok).toBe(false);
  });
});

describe('anti-dupe: random smelt/forge sequences conserve materials', () => {
  it('every bar made consumes its ores, every forged item its bars', () => {
    const rng = mulberry32(4040);
    const ids = [...SMELT_RECIPES.map((r) => ['smelt', r.id] as const), ...FORGE_RECIPES.map((r) => ['forge', r.id] as const)];
    let p = smith(99, { copper_ore: 6, iron_ore: 6, coal: 8, mithril_ore: 2, runite_ore: 2, adamantite_ore: 2 });
    p.bank = { coal: 50 };
    for (let i = 0; i < 2000; i++) {
      const [kind, id] = ids[Math.floor(rng() * ids.length)];
      const before = holdings(p);
      const r = kind === 'smelt' ? smeltOnce(p, id) : forgeOnce(p, id);
      const after = holdings(r.player);
      expect(r.player.inventory).toHaveLength(INVENTORY_SIZE);
      if (!r.ok) {
        expect(r.player).toBe(p);
        continue;
      }
      // Exactly one new product, inputs gone, nothing else touched.
      const inputs = kind === 'smelt' ? SMELT_MAP[id].inputs : [{ id: FORGE_MAP[id].bar, qty: FORGE_MAP[id].bars }];
      const want = { ...before };
      for (const it of inputs) {
        want[it.id] -= it.qty;
        if (want[it.id] === 0) delete want[it.id];
      }
      want[id] = (want[id] ?? 0) + 1;
      expect(after).toEqual(want);
      expect(r.player.bank).toEqual(p.bank);
      expect(levelForXp(r.player.xp.smithing)).toBe(99);
      p = r.player;
    }
    expect(p.stats.itemsSmithed).toBeGreaterThan(5);
  });
});
