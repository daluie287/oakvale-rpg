import { describe, expect, it } from 'vitest';
import { TICK_MS } from '../src/engine/combat.ts';
import { buy, sell, SHOP_STOCK, canEquip, deposit, withdraw } from '../src/engine/economy.ts';
import { addItem, countItem, emptyInventory, INVENTORY_SIZE, type Inventory } from '../src/engine/inventory.ts';
import { getItem, isItem, PICKAXE_INFO, sellPrice } from '../src/engine/items.ts';
import { createNewPlayer, newPlayer, sanitizePlayer, STARTER_GP, totalLevel, totalXp, type Player } from '../src/engine/player.ts';
import { sequenceRng } from '../src/engine/rng.ts';
import {
  bestPickaxe, gather, gatherChance, GATHER_NODES, miningSpeed, ORE_ROCKS, PICKAXE_IDS, skillTickMs,
} from '../src/engine/skilling.ts';
import { levelForXp, SKILL_NAMES, SKILL_SHORT, SKILLS, xpForLevel, XP_TABLE, type SkillId } from '../src/engine/xp.ts';

const SUCCEED = sequenceRng([0]);
const FAIL = sequenceRng([0.9999]);

function miner(levels: Partial<Record<SkillId, number>> = {}, inventory: Inventory = emptyInventory(), extra: Partial<Player> = {}): Player {
  const p = newPlayer('Miner', 0);
  const xp = { ...p.xp };
  for (const [s, l] of Object.entries(levels) as [SkillId, number][]) xp[s] = xpForLevel(l);
  return { ...p, xp, inventory, ...extra };
}
const withPick = (id = 'bronze_pickaxe', inv = emptyInventory()) => addItem(inv, id, 1).inv;

describe('500 GP starter gold', () => {
  it('new players start with 500 gp', () => {
    expect(STARTER_GP).toBe(500);
    expect(newPlayer('Fresh').gp).toBe(500);
    expect(createNewPlayer('Fresh').gp).toBe(500);
  });

  it('is enough to buy a Bronze or an Iron pickaxe right away', () => {
    for (const id of ['bronze_pickaxe', 'iron_pickaxe']) {
      const r = buy(newPlayer('Shopper'), id, 1);
      expect(r.ok).toBe(true);
      expect(countItem(r.player.inventory, id)).toBe(1);
      expect(r.player.gp).toBe(500 - getItem(id).value);
    }
    // ... but not a Steel one
    expect(buy(newPlayer('Shopper'), 'steel_pickaxe', 1).ok).toBe(false);
  });

  it('existing saves keep their own coin balance (no free top-up)', () => {
    expect(sanitizePlayer({ name: 'Old', xp: {}, gp: 7 })!.gp).toBe(7);
    expect(sanitizePlayer({ name: 'Rich', xp: {}, gp: 123456 })!.gp).toBe(123456);
  });
});

describe('Mining skill', () => {
  it('is the 8th skill with names', () => {
    expect(SKILLS).toHaveLength(11);
    expect(SKILLS[7]).toBe('mining');
    expect(SKILL_NAMES.mining).toBe('Mining');
    expect(SKILL_SHORT.mining).toBeTruthy();
  });

  it('uses the shared Lv 1-99 XP curve', () => {
    const p = miner({ mining: 1 });
    expect(levelForXp(p.xp.mining)).toBe(1);
    for (const l of [2, 15, 45, 75, 99]) expect(levelForXp(xpForLevel(l))).toBe(l);
    expect(levelForXp(XP_TABLE[99] + 1e6)).toBe(99);
  });

  it('counts toward total level and total xp', () => {
    const p = newPlayer('T');
    // 10 skills at level 1 + Hitpoints 10
    expect(totalLevel(p)).toBe(20);
    const m = { ...p, xp: { ...p.xp, mining: xpForLevel(30) } };
    expect(totalLevel(m)).toBe(20 + 29);
    expect(totalXp(m)).toBe(totalXp(p) + xpForLevel(30));
  });
});

describe('ore nodes', () => {
  const SPEC: [string, string, number, number][] = [
    ['copper_rock', 'copper_ore', 1, 15],
    ['iron_rock', 'iron_ore', 15, 35],
    ['coal_rock', 'coal', 30, 65],
    ['mithril_rock', 'mithril_ore', 45, 120],
    ['adamantite_rock', 'adamantite_ore', 60, 230],
    ['runite_rock', 'runite_ore', 75, 450],
  ];

  it('has the 6 spec\u2019d ores with levels and sell prices', () => {
    expect(ORE_ROCKS.map((n) => n.id)).toEqual(SPEC.map((s) => s[0]));
    for (const [node, ore, lvl, gp] of SPEC) {
      const n = GATHER_NODES[node];
      expect(n.skill).toBe('mining');
      expect(n.level).toBe(lvl);
      expect(n.product).toBe(ore);
      expect(isItem(ore)).toBe(true);
      expect(getItem(ore).kind).toBe('ore');
      expect(sellPrice(ore)).toBe(gp);
    }
  });

  it('higher ores give more xp and sell for more', () => {
    for (let i = 1; i < ORE_ROCKS.length; i++) {
      expect(ORE_ROCKS[i].xp).toBeGreaterThan(ORE_ROCKS[i - 1].xp);
      expect(sellPrice(ORE_ROCKS[i].product)).toBeGreaterThan(sellPrice(ORE_ROCKS[i - 1].product));
    }
  });

  it('enforces level requirements', () => {
    for (const n of ORE_ROCKS) {
      if (n.level > 1) {
        const low = miner({ mining: n.level - 1 }, withPick('rune_pickaxe'));
        const r = gather(low, n.id, SUCCEED);
        expect(r.ok).toBe(false);
        expect(r.stop).toBe(true);
        expect(gatherChance(n.level - 1, n)).toBe(0);
      }
      const ok = gather(miner({ mining: n.level }, withPick()), n.id, SUCCEED);
      expect(ok.ok).toBe(true);
      expect(ok.success).toBe(true);
    }
  });

  it('a successful swing adds ore, xp and the oresMined stat', () => {
    const p = miner({}, withPick());
    const r = gather(p, 'copper_rock', SUCCEED);
    expect(countItem(r.player.inventory, 'copper_ore')).toBe(1);
    expect(r.player.xp.mining).toBe(p.xp.mining + GATHER_NODES.copper_rock.xp);
    expect(r.player.stats.oresMined).toBe(1);
    expect(r.message).toMatch(/copper ore/);
  });

  it('a failed swing changes nothing', () => {
    const p = miner({}, withPick());
    const r = gather(p, 'copper_rock', FAIL);
    expect(r.ok).toBe(true);
    expect(r.success).toBe(false);
    expect(r.player).toBe(p);
    expect(r.message).toMatch(/pickaxe/);
  });

  it('requires a pickaxe', () => {
    const r = gather(miner(), 'copper_rock', SUCCEED);
    expect(r.ok).toBe(false);
    expect(r.stop).toBe(true);
    expect(r.message).toMatch(/pickaxe/i);
  });

  it('stops when the bag is full', () => {
    let inv = withPick();
    inv = addItem(inv, 'logs', INVENTORY_SIZE - 1).inv;
    const r = gather(miner({}, inv), 'copper_rock', SUCCEED);
    expect(r.ok).toBe(false);
    expect(r.stop).toBe(true);
  });

  it('levels up Mining', () => {
    const p = miner({}, withPick());
    const near = { ...p, xp: { ...p.xp, mining: xpForLevel(2) - 1 } };
    const r = gather(near, 'copper_rock', SUCCEED);
    expect(r.levelUp).toEqual({ skill: 'mining', level: 2 });
  });

  it('ores sell at the general store', () => {
    let inv = emptyInventory();
    inv = addItem(inv, 'runite_ore', 3).inv;
    const p = miner({}, inv, { gp: 0 });
    const r = sell(p, 0, 'all');
    expect(r.ok).toBe(true);
    expect(r.player.gp).toBe(3 * 450);
    expect(countItem(r.player.inventory, 'runite_ore')).toBe(0);
  });
});

describe('pickaxes', () => {
  const SPEC: [string, number, number, number][] = [
    ['bronze_pickaxe', 1, 120, 1.15],
    ['iron_pickaxe', 10, 350, 1.3],
    ['steel_pickaxe', 25, 950, 1.5],
    ['mithril_pickaxe', 40, 2400, 1.75],
    ['rune_pickaxe', 60, 6500, 2.1],
  ];

  it('defines the 5 spec\u2019d pickaxes, sold in the store', () => {
    expect(PICKAXE_IDS).toEqual(SPEC.map((s) => s[0]));
    expect(PICKAXE_INFO).toHaveLength(5);
    for (const [id, lvl, price, speed] of SPEC) {
      const d = getItem(id);
      expect(d.kind).toBe('tool');
      expect(d.req).toEqual({ skill: 'mining', level: lvl });
      expect(d.value).toBe(price);
      expect(d.speed).toBe(speed);
      expect(SHOP_STOCK.find((e) => e.id === id)?.price).toBe(price);
      expect(canEquip(newPlayer('x'), id).ok).toBe(false); // tools are never worn
    }
    expect(getItem('rune_pickaxe').name).toBe('Rune Pickaxe');
  });

  it('auto-picks the best pickaxe you can use from bag or bank', () => {
    expect(bestPickaxe(miner())).toBeNull();
    expect(miningSpeed(miner())).toBe(0);
    let inv = withPick('bronze_pickaxe');
    inv = withPick('rune_pickaxe', inv);
    // Rune needs 60 Mining: falls back to bronze
    expect(bestPickaxe(miner({ mining: 1 }, inv))?.id).toBe('bronze_pickaxe');
    expect(bestPickaxe(miner({ mining: 60 }, inv))?.id).toBe('rune_pickaxe');
    // Banked pickaxes count too
    const banked = miner({ mining: 30 }, emptyInventory(), { bank: { steel_pickaxe: 1, iron_pickaxe: 1 } });
    expect(bestPickaxe(banked)?.id).toBe('steel_pickaxe');
    expect(miningSpeed(banked)).toBe(1.5);
    // and bank entries of 0 do not
    expect(bestPickaxe(miner({ mining: 99 }, emptyInventory(), { bank: { rune_pickaxe: 0 } }))).toBeNull();
  });

  it('pickaxes make mining swings faster; other skills keep the base tick', () => {
    const tiers = SPEC.map(([id, lvl, , speed]) => {
      const ms = skillTickMs(miner({ mining: lvl }, withPick(id)), 'copper_rock');
      expect(ms).toBe(Math.round(TICK_MS / speed));
      return ms;
    });
    for (let i = 1; i < tiers.length; i++) expect(tiers[i]).toBeLessThan(tiers[i - 1]);
    expect(skillTickMs(miner({}, withPick('rune_pickaxe')), 'tree')).toBe(TICK_MS);
    expect(skillTickMs(miner(), 'copper_rock')).toBe(TICK_MS);
    expect(skillTickMs(miner(), 'nonsense')).toBe(TICK_MS);
  });

  it('banking and withdrawing a pickaxe conserves it', () => {
    const p = miner({}, withPick());
    const d = deposit(p, 0, 1);
    expect(d.ok).toBe(true);
    expect(d.player.bank.bronze_pickaxe).toBe(1);
    expect(bestPickaxe(d.player)?.id).toBe('bronze_pickaxe');
    const w = withdraw(d.player, 'bronze_pickaxe', 'all');
    expect(countItem(w.player.inventory, 'bronze_pickaxe')).toBe(1);
    expect(w.player.bank.bronze_pickaxe).toBeUndefined();
  });
});

describe('v1 -> v2 save migration', () => {
  /** A save exactly as v1 wrote it: 7 skills, version 1, no oresMined stat. */
  const v1Save = () => ({
    version: 1,
    name: 'Veteran',
    xp: { attack: xpForLevel(40), strength: xpForLevel(38), defence: xpForLevel(35), hitpoints: xpForLevel(40), woodcutting: 900, fishing: 1200, cooking: 1500 },
    hp: 30,
    gp: 12345,
    inventory: [{ id: 'lobster', qty: 1 }, { id: 'oak_logs', qty: 1 }, ...Array(26).fill(null)],
    bank: { ruby: 2, bones: 40 },
    equipment: { weapon: 'adamant_weapon', body: 'mithril_body' },
    combatStyle: 'aggressive',
    autoEat: false,
    stats: { kills: { cow: 12 }, deaths: 3, pqClears: 1, itemsCooked: 40, logsCut: 50, fishCaught: 60 },
    createdAt: 1000,
    updatedAt: 2000,
  });

  it('initialises a missing mining skill to 0 xp (level 1) without losing progress', () => {
    const s = sanitizePlayer(v1Save())!;
    expect(s).not.toBeNull();
    expect(s.version).toBe(4);
    expect(s.xp.mining).toBe(0);
    expect(levelForXp(s.xp.mining)).toBe(1);
    expect(s.xp.attack).toBe(xpForLevel(40));
    expect(s.xp.cooking).toBe(1500);
    expect(s.gp).toBe(12345);
    expect(s.hp).toBe(30);
    expect(s.bank).toEqual({ ruby: 2, bones: 40 });
    expect(s.equipment).toEqual({ weapon: 'adamant_weapon', body: 'mithril_body' });
    expect(s.inventory[0]).toEqual({ id: 'lobster', qty: 1 });
    expect(s.stats.kills).toEqual({ cow: 12 });
    expect(s.stats.logsCut).toBe(50);
    expect(s.stats.oresMined).toBe(0);
    expect(s.combatStyle).toBe('aggressive');
    expect(s.autoEat).toBe(false);
    expect(s.createdAt).toBe(1000);
  });

  it('migrated saves are stable (idempotent) and playable', () => {
    const once = sanitizePlayer(v1Save())!;
    const twice = sanitizePlayer(JSON.parse(JSON.stringify(once)))!;
    expect(twice).toEqual(once);
    const bought = buy(once, 'bronze_pickaxe', 1);
    expect(bought.ok).toBe(true);
    const mined = gather(bought.player, 'copper_rock', SUCCEED);
    expect(mined.success).toBe(true);
    expect(mined.player.xp.mining).toBeGreaterThan(0);
  });

  it('keeps existing mining progress and clamps junk', () => {
    expect(sanitizePlayer({ ...v1Save(), xp: { ...v1Save().xp, mining: 5000 } })!.xp.mining).toBe(5000);
    for (const junk of [-1, 'lots', Number.NaN, null, {}]) {
      expect(sanitizePlayer({ ...v1Save(), xp: { ...v1Save().xp, mining: junk } })!.xp.mining).toBe(0);
    }
  });
});

describe('level-aware pickaxe advice (regression: recommending Iron to a Lv 1 miner)', () => {
  it('recommends Bronze (120 GP) below Mining 10 and never a pickaxe the player cannot use', async () => {
    const { pickaxeHint, recommendedPickaxe } = await import('../src/engine/skilling.ts');
    for (const lvl of [1, 5, 9]) {
      const rec = recommendedPickaxe(lvl);
      expect(rec).toMatchObject({ id: 'bronze_pickaxe', name: 'Bronze Pickaxe', price: 120, level: 1 });
      expect(rec.next).toMatchObject({ id: 'iron_pickaxe', level: 10 });
      const hint = pickaxeHint(miner({ mining: lvl }));
      expect(hint).toContain('Bronze Pickaxe (120 GP)');
      expect(hint).not.toMatch(/Buy an? Iron/);
      expect(hint).toContain('Mining 10');
    }
    for (let lvl = 1; lvl <= 99; lvl++) expect(recommendedPickaxe(lvl).level).toBeLessThanOrEqual(lvl);
  });

  it('follows the Mining level up the tiers', async () => {
    const { recommendedPickaxe, pickaxeHint } = await import('../src/engine/skilling.ts');
    expect(recommendedPickaxe(10).id).toBe('iron_pickaxe');
    expect(recommendedPickaxe(24).id).toBe('iron_pickaxe');
    expect(recommendedPickaxe(25).id).toBe('steel_pickaxe');
    expect(recommendedPickaxe(99)).toMatchObject({ id: 'rune_pickaxe', next: null });
    expect(pickaxeHint(miner({ mining: 12 }))).toContain('Iron Pickaxe (350 GP)');
    expect(pickaxeHint(miner({ mining: 99 }))).not.toMatch(/unlocks/);
    const iron = PICKAXE_INFO.find((p) => p.tier === 'iron')!;
    expect(recommendedPickaxe(10).price).toBe(iron.price);
  });

  it('unmetRequirement flags pickaxes and gear above the player level', async () => {
    const { unmetRequirement } = await import('../src/engine/economy.ts');
    const p = miner({ mining: 1, attack: 1 });
    expect(unmetRequirement(p, 'bronze_pickaxe')).toBeNull();
    expect(unmetRequirement(p, 'iron_pickaxe')).toEqual({ skill: 'mining', level: 10 });
    expect(unmetRequirement(miner({ mining: 10 }), 'iron_pickaxe')).toBeNull();
    const gated = SHOP_STOCK.map((e) => getItem(e.id)).find((d) => d.slot && d.req && d.req.level > 1)!;
    expect(unmetRequirement(p, gated.id)).toEqual(gated.req);
    expect(unmetRequirement(p, 'shrimp')).toBeNull();
  });
});
