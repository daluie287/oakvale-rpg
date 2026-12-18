import { describe, expect, it } from 'vitest';
import {
  INVENTORY_SIZE,
  MAX_SAFE_QUANTITY,
  addItem,
  capacityFor,
  countItem,
  emptyInventory,
  findSlot,
  freeSlots,
  removeAt,
  removeItem,
  usedSlots,
  type Inventory,
} from '../src/engine/inventory.ts';
import { SHOP_STOCK, addToBank, buy, canEquip, deposit, depositInventory, equip, grantPQLoot, pickupLoot, sell, unequip, withdraw } from '../src/engine/economy.ts';
import { EQUIP_SLOTS, ITEM_LIST, SELL_RATIO, getItem, isItem, sellPrice, type EquipSlot } from '../src/engine/items.ts';
import { HITPOINTS_START_XP, SKILLS, xpForLevel, type SkillId } from '../src/engine/xp.ts';
import { MAX_GP, MAX_XP, maxHp, newPlayer, sanitizePlayer, STARTER_GP, type Player } from '../src/engine/player.ts';
import { mulberry32, randInt, type Rng } from '../src/engine/rng.ts';

function player(over: Partial<Player> = {}, levels: Partial<Record<SkillId, number>> = {}): Player {
  const p = newPlayer('Tester', 0);
  const xp = { ...p.xp };
  for (const [s, l] of Object.entries(levels) as [SkillId, number][]) xp[s] = xpForLevel(l);
  // Start from a bare character (no starter gear) so tests control equipment explicitly.
  return { ...p, xp, equipment: {}, ...over };
}

function inv(...items: [string, number][]): Inventory {
  let i = emptyInventory();
  for (const [id, q] of items) i = addItem(i, id, q).inv;
  return i;
}

/** Total count of every item across inventory, bank and equipment. */
function holdings(p: Player): Map<string, number> {
  const m = new Map<string, number>();
  const add = (id: string, q: number) => m.set(id, (m.get(id) ?? 0) + q);
  for (const s of p.inventory) if (s) add(s.id, s.qty);
  for (const [id, q] of Object.entries(p.bank)) add(id, q);
  for (const slot of EQUIP_SLOTS) {
    const id = p.equipment[slot];
    if (id) add(id, 1);
  }
  return m;
}

function total(m: Map<string, number>): number {
  let n = 0;
  for (const v of m.values()) n += v;
  return n;
}

function expectValidInventory(i: Inventory) {
  expect(i).toHaveLength(INVENTORY_SIZE);
  const stackSlots = new Map<string, number>();
  for (const s of i) {
    if (!s) continue;
    expect(isItem(s.id)).toBe(true);
    expect(Number.isInteger(s.qty)).toBe(true);
    expect(s.qty).toBeGreaterThan(0);
    if (getItem(s.id).stackable) stackSlots.set(s.id, (stackSlots.get(s.id) ?? 0) + 1);
    else expect(s.qty).toBe(1);
  }
  for (const n of stackSlots.values()) expect(n).toBe(1);
}

describe('newPlayer', () => {
  it('starts with bronze sword & shield equipped and food in the bag', () => {
    const p = newPlayer('Starter');
    expect(p.equipment.weapon).toBe('bronze_weapon');
    expect(p.equipment.shield).toBe('bronze_shield');
    expect(p.inventory.some((s) => s?.id === 'shrimp')).toBe(true);
  });
});

describe('inventory basics', () => {
  it('has 28 empty slots', () => {
    const i = emptyInventory();
    expect(INVENTORY_SIZE).toBe(28);
    expect(i).toHaveLength(28);
    expect(freeSlots(i)).toBe(28);
    expect(usedSlots(i)).toBe(0);
  });

  it('stackables share one slot', () => {
    let i = addItem(emptyInventory(), 'feathers', 10).inv;
    i = addItem(i, 'feathers', 15).inv;
    expect(usedSlots(i)).toBe(1);
    expect(countItem(i, 'feathers')).toBe(25);
    expect(capacityFor(i, 'feathers')).toBeGreaterThan(1_000_000);
  });

  it('non-stackables take one slot each', () => {
    const r = addItem(emptyInventory(), 'logs', 5);
    expect(r.added).toBe(5);
    expect(usedSlots(r.inv)).toBe(5);
    expect(r.inv.filter(Boolean).every((s) => s!.qty === 1)).toBe(true);
    expect(capacityFor(r.inv, 'logs')).toBe(23);
  });

  it('partial fill reports leftover', () => {
    const start = inv(['logs', 25]);
    const r = addItem(start, 'trout', 5);
    expect(r.added).toBe(3);
    expect(r.leftover).toBe(2);
    expect(freeSlots(r.inv)).toBe(0);
    expect(countItem(r.inv, 'trout')).toBe(3);
  });

  it('stackable into a full bag: stacks if present, otherwise fully leftover', () => {
    const full = inv(['feathers', 1], ['logs', 27]);
    const r1 = addItem(full, 'feathers', 99);
    expect(r1).toMatchObject({ added: 99, leftover: 0 });
    const r2 = addItem(full, 'bones', 4);
    expect(r2).toMatchObject({ added: 0, leftover: 4 });
    expect(r2.inv).toEqual(full);
    expect(capacityFor(full, 'bones')).toBe(0);
  });

  it('rejects unknown items and invalid quantities', () => {
    const i = emptyInventory();
    expect(addItem(i, 'excalibur', 1)).toMatchObject({ added: 0, leftover: 1 });
    expect(addItem(i, 'logs', 0)).toMatchObject({ added: 0 });
    expect(addItem(i, 'logs', -3)).toMatchObject({ added: 0, leftover: 0 });
    expect(addItem(i, 'feathers', Infinity).added).toBe(0);
    expect(addItem(i, 'feathers', 2.7).added).toBe(2);
  });

  it('removeItem removes up to qty, from the last slots first', () => {
    const start = inv(['logs', 3], ['trout', 1], ['logs', 1]);
    const r = removeItem(start, 'logs', 2);
    expect(r.removed).toBe(2);
    expect(countItem(r.inv, 'logs')).toBe(2);
    expect(r.inv[4]).toBeNull(); // last logs
    expect(r.inv[3]?.id).toBe('trout');
    const all = removeItem(start, 'logs', 100);
    expect(all.removed).toBe(4);
    expect(countItem(all.inv, 'logs')).toBe(0);
    expect(removeItem(start, 'ruby', 1).removed).toBe(0);
  });

  it('removeItem partially reduces a stack', () => {
    const r = removeItem(inv(['feathers', 10]), 'feathers', 4);
    expect(r.removed).toBe(4);
    expect(countItem(r.inv, 'feathers')).toBe(6);
  });

  it('removeAt removes from a specific slot', () => {
    const start = inv(['feathers', 10], ['logs', 1]);
    const r = removeAt(start, 0, 3);
    expect(r).toMatchObject({ removed: 3, id: 'feathers' });
    expect(r.inv[0]).toEqual({ id: 'feathers', qty: 7 });
    const r2 = removeAt(start, 0, 50);
    expect(r2.removed).toBe(10);
    expect(r2.inv[0]).toBeNull();
    expect(removeAt(start, 5, 1)).toMatchObject({ removed: 0, id: null });
    expect(removeAt(start, 0, -2).removed).toBe(0);
  });

  it('removeAt with a non-numeric quantity removes nothing', () => {
    const start = inv(['feathers', 10]);
    const r = removeAt(start, 0, Number.NaN);
    expect(r.removed).toBe(0);
    expect(r.inv[0]).toEqual({ id: 'feathers', qty: 10 });
  });

  it('findSlot returns the first matching slot', () => {
    const i = inv(['logs', 2], ['trout', 1]);
    expect(findSlot(i, (id) => id === 'trout')).toBe(2);
    expect(findSlot(i, (id) => id === 'ruby')).toBe(-1);
  });

  it('never mutates input arrays', () => {
    const start = inv(['feathers', 10], ['logs', 2]);
    const snap = structuredClone(start);
    addItem(start, 'feathers', 5);
    addItem(start, 'logs', 3);
    removeItem(start, 'logs', 1);
    removeItem(start, 'feathers', 2);
    removeAt(start, 0, 1);
    removeAt(start, 1, 1);
    expect(start).toEqual(snap);
  });
});

describe('bank', () => {
  it('deposit 1 of a stack / of a non-stackable', () => {
    const p = player({ inventory: inv(['feathers', 10], ['logs', 3]) });
    const r = deposit(p, 0, 1);
    expect(r.ok).toBe(true);
    expect(countItem(r.player.inventory, 'feathers')).toBe(9);
    expect(r.player.bank.feathers).toBe(1);
    const r2 = deposit(p, 1, 1);
    expect(countItem(r2.player.inventory, 'logs')).toBe(2);
    expect(r2.player.inventory[1]).toBeNull(); // clicked slot first
    expect(r2.player.bank.logs).toBe(1);
  });

  it('deposit N takes from the clicked slot then elsewhere', () => {
    const p = player({ inventory: inv(['logs', 5]) });
    const r = deposit(p, 2, 3);
    expect(r.player.inventory[2]).toBeNull();
    expect(countItem(r.player.inventory, 'logs')).toBe(2);
    expect(r.player.bank.logs).toBe(3);
  });

  it("deposit 'all' banks every matching item", () => {
    const p = player({ inventory: inv(['logs', 5], ['trout', 2]), bank: { logs: 4 } });
    const r = deposit(p, 0, 'all');
    expect(countItem(r.player.inventory, 'logs')).toBe(0);
    expect(countItem(r.player.inventory, 'trout')).toBe(2);
    expect(r.player.bank.logs).toBe(9);
  });

  it('deposit more than held is capped; empty slot / zero / NaN fail', () => {
    const p = player({ inventory: inv(['logs', 2]) });
    const r = deposit(p, 0, 50);
    expect(r.player.bank.logs).toBe(2);
    expect(deposit(p, 10, 1).ok).toBe(false);
    expect(deposit(p, 0, 0).ok).toBe(false);
    const nan = deposit(p, 0, Number.NaN);
    expect(nan.ok).toBe(false);
    expect(nan.player).toBe(p);
  });

  it('deposit entire inventory', () => {
    const p = player({ inventory: inv(['feathers', 10], ['logs', 3], ['trout', 1]), bank: { feathers: 1 } });
    const r = depositInventory(p);
    expect(r.ok).toBe(true);
    expect(freeSlots(r.player.inventory)).toBe(28);
    expect(r.player.bank).toEqual({ feathers: 11, logs: 3, trout: 1 });
    expect(depositInventory(r.player).ok).toBe(false);
  });

  it('withdraw 1 / 5 / all', () => {
    const p = player({ inventory: emptyInventory(), bank: { logs: 10, feathers: 500 } });
    const one = withdraw(p, 'logs', 1);
    expect(countItem(one.player.inventory, 'logs')).toBe(1);
    expect(one.player.bank.logs).toBe(9);
    const five = withdraw(p, 'logs', 5);
    expect(countItem(five.player.inventory, 'logs')).toBe(5);
    expect(five.player.bank.logs).toBe(5);
    const all = withdraw(p, 'logs', 'all');
    expect(countItem(all.player.inventory, 'logs')).toBe(10);
    expect(all.player.bank.logs).toBeUndefined();
    const feathers = withdraw(p, 'feathers', 'all');
    expect(countItem(feathers.player.inventory, 'feathers')).toBe(500);
    expect(usedSlots(feathers.player.inventory)).toBe(1);
  });

  it('withdraw is capped by free slots and never creates items', () => {
    const p = player({ inventory: inv(['trout', 25]), bank: { logs: 10 } });
    const r = withdraw(p, 'logs', 'all');
    expect(r.ok).toBe(true);
    expect(countItem(r.player.inventory, 'logs')).toBe(3);
    expect(r.player.bank.logs).toBe(7);
    expect(r.message).toMatch(/full/i);
    const full = withdraw(r.player, 'logs', 1);
    expect(full.ok).toBe(false);
    expect(full.player).toBe(r.player);
  });

  it('withdraw rejects missing / unknown / invalid', () => {
    const p = player({ bank: { logs: 2 } });
    expect(withdraw(p, 'ruby', 1).ok).toBe(false);
    expect(withdraw(p, 'not_real', 1).ok).toBe(false);
    expect(withdraw(p, 'logs', 0).ok).toBe(false);
    expect(withdraw(p, 'logs', -5).ok).toBe(false);
    const huge = withdraw(p, 'logs', 999);
    expect(countItem(huge.player.inventory, 'logs')).toBe(2);
  });
});

describe('equipment', () => {
  it('enforces level requirements', () => {
    const p = player({ inventory: inv(['rune_weapon', 1], ['rune_body', 1]) });
    expect(canEquip(p, 'rune_weapon').ok).toBe(false);
    const r = equip(p, 0);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Attack level 40/);
    expect(r.player).toBe(p);
    expect(equip(p, 1).message).toMatch(/Defence level 40/);
    const strong = player({ inventory: p.inventory }, { attack: 40, defence: 40 });
    expect(equip(strong, 0).ok).toBe(true);
    expect(equip(strong, 1).ok).toBe(true);
  });

  it('rejects non-equippable items and empty slots', () => {
    const p = player({ inventory: inv(['trout', 1]) });
    expect(canEquip(p, 'trout').ok).toBe(false);
    expect(equip(p, 0).ok).toBe(false);
    expect(equip(p, 5).ok).toBe(false);
  });

  it('equip moves the item from the bag to the slot', () => {
    const p = player({ inventory: inv(['bronze_weapon', 1]) });
    const r = equip(p, 0);
    expect(r.ok).toBe(true);
    expect(r.player.equipment.weapon).toBe('bronze_weapon');
    expect(r.player.inventory[0]).toBeNull();
  });

  it('equip swap puts the old item back into the same slot', () => {
    const p = player({ inventory: inv(['trout', 3], ['iron_weapon', 1]), equipment: { weapon: 'bronze_weapon' } }, { attack: 5 });
    const r = equip(p, 3);
    expect(r.ok).toBe(true);
    expect(r.player.equipment.weapon).toBe('iron_weapon');
    expect(r.player.inventory[3]).toEqual({ id: 'bronze_weapon', qty: 1 });
    expect(total(holdings(r.player))).toBe(total(holdings(p)));
  });

  it('unequip needs a free slot', () => {
    const p = player({ inventory: inv(['logs', 28]), equipment: { helm: 'bronze_helm' } });
    const r = unequip(p, 'helm');
    expect(r.ok).toBe(false);
    expect(r.player).toBe(p);
    const freed = { ...p, inventory: removeAt(p.inventory, 0).inv };
    const ok = unequip(freed, 'helm');
    expect(ok.ok).toBe(true);
    expect(ok.player.equipment.helm).toBeUndefined();
    expect(countItem(ok.player.inventory, 'bronze_helm')).toBe(1);
    expect(unequip(ok.player, 'helm').ok).toBe(false);
  });
});

describe('shop', () => {
  it('buy deducts gp and adds items', () => {
    const p = player({ inventory: emptyInventory(), gp: 100 });
    const r = buy(p, 'bread', 3);
    const price = getItem('bread').value;
    expect(r.ok).toBe(true);
    expect(countItem(r.player.inventory, 'bread')).toBe(3);
    expect(r.player.gp).toBe(100 - 3 * price);
  });

  it('buy is limited by gp', () => {
    const price = getItem('trout').value;
    const p = player({ inventory: emptyInventory(), gp: price * 2 + 1 });
    const r = buy(p, 'trout', 10);
    expect(countItem(r.player.inventory, 'trout')).toBe(2);
    expect(r.player.gp).toBe(1);
    const broke = buy({ ...p, gp: price - 1 }, 'trout', 1);
    expect(broke.ok).toBe(false);
    expect(broke.message).toMatch(/coins/i);
  });

  it('buy is capped by inventory capacity and only charges for what fits', () => {
    const p = player({ inventory: inv(['logs', 26]), gp: 10_000 });
    const r = buy(p, 'bread', 10);
    expect(countItem(r.player.inventory, 'bread')).toBe(2);
    expect(r.player.gp).toBe(10_000 - 2 * getItem('bread').value);
    const full = buy(r.player, 'bread', 1);
    expect(full.ok).toBe(false);
    expect(full.player).toBe(r.player);
  });

  it('buy rejects unknown / unstocked items and bad quantities', () => {
    const p = player({ gp: 1_000_000 });
    expect(buy(p, 'demon_slayer_trophy', 1).ok).toBe(false);
    expect(buy(p, 'not_an_item', 1).ok).toBe(false);
    expect(buy(p, 'bread', 0).ok).toBe(false);
    expect(buy(p, 'bread', -1).ok).toBe(false);
  });

  it('shop prices equal item value', () => {
    for (const e of SHOP_STOCK) expect(e.price).toBe(getItem(e.id).value);
  });

  it('sellPrice is floor(value * 0.5)', () => {
    expect(SELL_RATIO).toBe(0.5);
    for (const it of ITEM_LIST) expect(sellPrice(it.id)).toBe(Math.floor(it.value * 0.5));
  });

  it('sell removes items and pays sellPrice each', () => {
    const p = player({ inventory: inv(['feathers', 11], ['trout', 3]), gp: 0 });
    const r = sell(p, 0, 5);
    expect(countItem(r.player.inventory, 'feathers')).toBe(6);
    expect(r.player.gp).toBe(5 * sellPrice('feathers'));
    const r2 = sell(p, 1, 'all');
    expect(countItem(r2.player.inventory, 'trout')).toBe(0);
    expect(r2.player.gp).toBe(3 * sellPrice('trout'));
    expect(sell(p, 20, 1).ok).toBe(false);
    expect(sell(p, 0, 0).ok).toBe(false);
  });

  it('sell with a non-numeric quantity changes nothing', () => {
    const p = player({ inventory: inv(['feathers', 11]), gp: 7 });
    const r = sell(p, 0, Number.NaN);
    expect(r.ok).toBe(false);
    expect(r.player).toBe(p);
  });

  it('buy-then-sell always loses money (no arbitrage)', () => {
    for (const e of SHOP_STOCK) expect(sellPrice(e.id)).toBeLessThan(e.price);
  });
});

describe('anti-dupe property test', () => {
  type Op = 'deposit' | 'depositAll' | 'depositInv' | 'withdraw' | 'equip' | 'unequip' | 'buy' | 'sell';
  const OPS: Op[] = ['deposit', 'depositAll', 'depositInv', 'withdraw', 'equip', 'unequip', 'buy', 'sell'];

  function pick<T>(rng: Rng, xs: T[]): T {
    return xs[Math.floor(rng() * xs.length)];
  }

  function randomQty(rng: Rng): number | 'all' {
    const r = rng();
    if (r < 0.2) return 'all';
    if (r < 0.3) return 0;
    if (r < 0.35) return -3;
    return randInt(rng, 1, 30);
  }

  for (const seed of [1, 2, 3, 1337, 98765]) {
    it(`conserves items and gp over 500 random ops (seed ${seed})`, () => {
      const rng = mulberry32(seed);
      let p = player(
        {
          gp: 50_000,
          inventory: inv(['feathers', 40], ['bones', 7], ['logs', 4], ['bronze_weapon', 1], ['iron_helm', 1], ['trout', 3]),
          bank: { ruby: 2, steel_body: 1, logs: 6, feathers: 5 },
          equipment: { shield: 'bronze_shield' },
        },
        { attack: 15, defence: 15 },
      );

      for (let step = 0; step < 500; step++) {
        const op = pick(rng, OPS);
        const before = holdings(p);
        const gpBefore = p.gp;
        let r: { player: Player; ok: boolean };
        let tradedId: string | null = null;
        switch (op) {
          case 'deposit':
            r = deposit(p, randInt(rng, 0, 27), randomQty(rng));
            break;
          case 'depositAll':
            r = deposit(p, randInt(rng, 0, 27), 'all');
            break;
          case 'depositInv':
            r = rng() < 0.2 ? depositInventory(p) : { player: p, ok: false };
            break;
          case 'withdraw': {
            const ids = Object.keys(p.bank);
            const id = ids.length && rng() < 0.9 ? pick(rng, ids) : 'ruby';
            r = withdraw(p, id, randomQty(rng));
            break;
          }
          case 'equip':
            r = equip(p, randInt(rng, 0, 27));
            break;
          case 'unequip':
            r = unequip(p, pick(rng, EQUIP_SLOTS as EquipSlot[]));
            break;
          case 'buy': {
            tradedId = pick(rng, SHOP_STOCK).id;
            const q = randInt(rng, -1, 6);
            r = buy(p, tradedId, q);
            break;
          }
          case 'sell': {
            const slot = randInt(rng, 0, 27);
            tradedId = p.inventory[slot]?.id ?? null;
            r = sell(p, slot, randomQty(rng));
            break;
          }
        }
        const after = holdings(r.player);

        expectValidInventory(r.player.inventory);
        expect(Number.isInteger(r.player.gp)).toBe(true);
        expect(r.player.gp).toBeGreaterThanOrEqual(0);
        for (const q of Object.values(r.player.bank)) expect(q).toBeGreaterThan(0);
        for (const slot of EQUIP_SLOTS) {
          const id = r.player.equipment[slot];
          if (id) expect(getItem(id).slot).toBe(slot);
        }
        if (!r.ok) expect(r.player).toBe(p);

        if (op === 'buy' || op === 'sell') {
          // only the traded item may change
          const ids = new Set([...before.keys(), ...after.keys()]);
          for (const id of ids) if (id !== tradedId) expect(after.get(id) ?? 0).toBe(before.get(id) ?? 0);
          const delta = tradedId ? (after.get(tradedId) ?? 0) - (before.get(tradedId) ?? 0) : 0;
          if (op === 'buy') {
            expect(delta).toBeGreaterThanOrEqual(0);
            const price = SHOP_STOCK.find((e) => e.id === tradedId)!.price;
            expect(gpBefore - r.player.gp).toBe(delta * price);
          } else {
            expect(delta).toBeLessThanOrEqual(0);
            expect(r.player.gp - gpBefore).toBe(tradedId ? -delta * sellPrice(tradedId) + 0 : 0);
          }
        } else {
          // bank / equipment moves conserve every item exactly, and never touch gp
          expect(after).toEqual(before);
          expect(r.player.gp).toBe(gpBefore);
        }
        p = r.player;
      }
    });
  }
});

describe('sanitizePlayer', () => {
  it('rejects garbage', () => {
    for (const bad of [null, undefined, 0, 42, 'save', true, [], {}, { name: 5, xp: {} }, { name: 'x' }, { name: 'x', xp: 'lots' }, { xp: {} }]) {
      expect(sanitizePlayer(bad)).toBeNull();
    }
  });

  it('round-trips a valid save', () => {
    const p = player({ gp: 123, bank: { logs: 4 }, equipment: { weapon: 'bronze_weapon' }, combatStyle: 'defensive', autoEat: false });
    const s = sanitizePlayer(JSON.parse(JSON.stringify(p)));
    expect(s).toEqual(p);
  });

  it('repairs bad numeric values', () => {
    const s = sanitizePlayer({
      name: 'A very long name that exceeds twenty chars',
      xp: { attack: -50, strength: 'lots', defence: 1e3, hitpoints: 0, cooking: Number.NaN },
      gp: -5,
      combatStyle: 'berserk',
      autoEat: 'yes',
      stats: { deaths: -1, kills: { cow: 2.9, chicken: -3 } },
      createdAt: -1,
    })!;
    expect(s).not.toBeNull();
    expect(s.name.length).toBeLessThanOrEqual(20);
    expect(s.xp.attack).toBe(0);
    expect(s.xp.strength).toBe(0);
    expect(s.xp.defence).toBe(1000);
    expect(s.xp.cooking).toBe(0);
    expect(s.xp.hitpoints).toBe(HITPOINTS_START_XP);
    expect(s.gp).toBe(STARTER_GP);
    expect(s.combatStyle).toBe('accurate');
    expect(s.autoEat).toBe(true);
    expect(s.stats.deaths).toBe(0);
    expect(s.stats.kills).toEqual({ cow: 2, chicken: 0 });
    expect(s.createdAt).toBeGreaterThanOrEqual(0);
    for (const sk of SKILLS) expect(Number.isFinite(s.xp[sk])).toBe(true);
  });

  it('floors fractional gp', () => {
    expect(sanitizePlayer({ name: 'x', xp: {}, gp: 12.9 })!.gp).toBe(12);
  });

  it('clamps hp into [1, maxHp]', () => {
    const base = { name: 'x', xp: {} };
    const hi = sanitizePlayer({ ...base, hp: 999 })!;
    expect(hi.hp).toBe(maxHp(hi));
    expect(sanitizePlayer({ ...base, hp: 0 })!.hp).toBe(1);
    expect(sanitizePlayer({ ...base, hp: -5 })!.hp).toBe(10);
    expect(sanitizePlayer({ ...base, hp: 'full' })!.hp).toBe(10);
    expect(sanitizePlayer({ ...base, hp: 7.8 })!.hp).toBe(7);
  });

  it('drops unknown items, bad quantities and forces non-stackables to qty 1', () => {
    const s = sanitizePlayer({
      name: 'x',
      xp: { defence: xpForLevel(40) },
      inventory: [
        { id: 'excalibur', qty: 1 },
        { id: 'logs', qty: 50 },
        { id: 'feathers', qty: 120 },
        { id: 'bones', qty: 0 },
        { id: 'trout', qty: -1 },
        null,
        'junk',
        { qty: 4 },
        { id: 'ruby', qty: 3.7 },
        ...Array.from({ length: 40 }, () => ({ id: 'logs', qty: 1 })),
      ],
      bank: { logs: 5, unicorn: 3, ruby: -2, bones: 'many', feathers: 2.5 },
      equipment: { weapon: 'rune_body', body: 'rune_body', helm: 'nonsense', shield: 42 },
    })!;
    expectValidInventory(s.inventory);
    expect(s.inventory[0]).toBeNull();
    expect(s.inventory[1]).toEqual({ id: 'logs', qty: 1 });
    expect(s.inventory[2]).toEqual({ id: 'feathers', qty: 120 });
    expect(s.inventory[3]).toBeNull();
    expect(s.inventory[4]).toBeNull();
    expect(s.inventory[8]).toEqual({ id: 'ruby', qty: 3 });
    expect(s.bank).toEqual({ logs: 5, feathers: 2 });
    expect(s.equipment).toEqual({ body: 'rune_body' });
  });

  it('rejects Object.prototype keys as item ids', () => {
    for (const id of ['__proto__', 'toString', 'constructor', 'hasOwnProperty']) {
      expect(isItem(id)).toBe(false);
      expect(() => getItem(id)).toThrow();
    }
    const s = sanitizePlayer({ name: 'x', xp: {}, inventory: [{ id: 'constructor', qty: 1 }, { id: 'toString', qty: 2 }], bank: { toString: 5, valueOf: 1 } })!;
    expect(s.inventory.every((slot) => slot === null)).toBe(true);
    expect(s.bank).toEqual({});
  });

  it('never throws on random junk', () => {
    const rng = mulberry32(77);
    const junk = (): unknown => {
      const r = rng();
      if (r < 0.15) return null;
      if (r < 0.3) return rng() * 1e6 - 5e5;
      if (r < 0.45) return 'str' + Math.floor(rng() * 10);
      if (r < 0.55) return pick(['logs', 'feathers', 'rune_weapon', '__proto__']);
      if (r < 0.7) return [junk(), junk()];
      if (r < 0.8) return Number.NaN;
      return { id: junk(), qty: junk() };
    };
    const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)];
    for (let i = 0; i < 300; i++) {
      const raw = { name: 'n', xp: { attack: junk(), hitpoints: junk() }, gp: junk(), hp: junk(), inventory: Array.from({ length: 30 }, junk), bank: { logs: junk() }, equipment: { weapon: junk() } };
      const s = sanitizePlayer(raw);
      expect(s).not.toBeNull();
      expectValidInventory(s!.inventory);
      expect(s!.hp).toBeGreaterThanOrEqual(1);
      expect(s!.hp).toBeLessThanOrEqual(maxHp(s!));
      expect(Number.isFinite(s!.gp)).toBe(true);
    }
  });
});

describe('anti-dupe: safe-integer quantity caps', () => {
  const totalOf = (p: Player, id: string) => countItem(p.inventory, id) + (p.bank[id] ?? 0);

  it('a 1e20 bank quantity is clamped on load and cannot duplicate items through withdraw/deposit', () => {
    const raw = JSON.parse(JSON.stringify({ ...newPlayer('Duper', 0), bank: { feathers: 1e20, ruby: 2 ** 60 }, inventory: [] }));
    const s = sanitizePlayer(raw)!;
    expect(s.bank.feathers).toBe(MAX_SAFE_QUANTITY);
    expect(s.bank.ruby).toBe(MAX_SAFE_QUANTITY);
    expect(Number.isSafeInteger(s.bank.feathers)).toBe(true);

    const before = totalOf(s, 'feathers');
    let p = s;
    for (let i = 0; i < 5; i++) {
      const w = withdraw(p, 'feathers', 'all');
      expect(w.ok).toBe(true);
      p = w.player;
      expect(totalOf(p, 'feathers')).toBe(before);
      const slot = p.inventory.findIndex((x) => x?.id === 'feathers');
      const d = deposit(p, slot, 'all');
      expect(d.ok).toBe(true);
      p = d.player;
      expect(totalOf(p, 'feathers')).toBe(before);
    }
    for (const q of Object.values(p.bank)) expect(Number.isSafeInteger(q) && q <= MAX_SAFE_QUANTITY).toBe(true);
  });

  it('unsanitized 1e20 bank entries are never withdrawn (no float precision dupes)', () => {
    const p = player({ bank: { feathers: 1e20 } });
    expect(withdraw(p, 'feathers', 'all').ok).toBe(false);
  });

  it('deposit refuses to overflow a full bank stack and keeps items in the bag', () => {
    const p = player({ bank: { feathers: MAX_SAFE_QUANTITY - 5 }, inventory: addItem(emptyInventory(), 'feathers', 10).inv });
    const d = deposit(p, 0, 'all');
    expect(d.ok).toBe(true);
    expect(d.player.bank.feathers).toBe(MAX_SAFE_QUANTITY);
    expect(countItem(d.player.inventory, 'feathers')).toBe(5);
    expect(deposit(d.player, 0, 'all').ok).toBe(false);
    expect(totalOf(d.player, 'feathers')).toBe(totalOf(p, 'feathers'));

    const all = depositInventory(d.player);
    expect(all.ok).toBe(false);
    expect(countItem(all.player.inventory, 'feathers')).toBe(5);
  });

  it('depositInventory banks what fits and leaves overflowing stacks behind', () => {
    const p = player({ bank: { feathers: MAX_SAFE_QUANTITY }, inventory: addItem(addItem(emptyInventory(), 'feathers', 3).inv, 'logs', 2).inv });
    const r = depositInventory(p);
    expect(r.ok).toBe(true);
    expect(r.player.bank.logs).toBe(2);
    expect(r.player.bank.feathers).toBe(MAX_SAFE_QUANTITY);
    expect(countItem(r.player.inventory, 'feathers')).toBe(3);
  });

  it('inventory stacks cap at MAX_SAFE_QUANTITY', () => {
    const start = addItem(emptyInventory(), 'feathers', MAX_SAFE_QUANTITY - 1).inv;
    expect(capacityFor(start, 'feathers')).toBe(1);
    const r = addItem(start, 'feathers', 10);
    expect(r).toMatchObject({ added: 1, leftover: 9 });
    expect(countItem(r.inv, 'feathers')).toBe(MAX_SAFE_QUANTITY);
    expect(addItem(emptyInventory(), 'feathers', 1e20).added).toBe(MAX_SAFE_QUANTITY);
  });

  it('withdraw into an almost-full stack only moves what fits', () => {
    const p = player({ bank: { feathers: 100 }, inventory: addItem(emptyInventory(), 'feathers', MAX_SAFE_QUANTITY - 30).inv });
    const r = withdraw(p, 'feathers', 'all');
    expect(r.ok).toBe(true);
    expect(r.player.bank.feathers).toBe(70);
    expect(countItem(r.player.inventory, 'feathers')).toBe(MAX_SAFE_QUANTITY);
  });

  it('selling never overflows the coin pouch', () => {
    const p = player({ gp: MAX_GP - 1, inventory: addItem(emptyInventory(), 'ruby', 10).inv });
    expect(sell(p, 0, 'all').ok).toBe(false);
    const q = player({ gp: MAX_GP - sellPrice('ruby') * 3, inventory: addItem(emptyInventory(), 'ruby', 10).inv });
    const r = sell(q, 0, 'all');
    expect(r.ok).toBe(true);
    expect(r.player.gp).toBe(MAX_GP);
    expect(countItem(r.player.inventory, 'ruby')).toBe(7);
  });

  it('buy rejects non-finite amounts', () => {
    const p = player({ gp: 1000 });
    expect(buy(p, 'bread', Infinity).ok).toBe(false);
    expect(buy(p, 'bread', NaN).ok).toBe(false);
  });

  it('addToBank and grantPQLoot cap bank, coins and stacks', () => {
    expect(addToBank({ ruby: MAX_SAFE_QUANTITY - 1 }, 'ruby', 5)).toMatchObject({ added: 1, overflow: 4 });
    expect(addToBank({}, 'ruby', 1e20).added).toBe(0);
    const p = player({ gp: MAX_GP - 10, bank: { ruby: MAX_SAFE_QUANTITY } });
    const full = { ...p, inventory: p.inventory.map(() => ({ id: 'logs', qty: 1 })) };
    const r = grantPQLoot(full, { gp: 1200, items: [{ id: 'ruby', qty: 2 }, { id: 'lobster', qty: 3 }] });
    expect(r.gp).toBe(MAX_GP);
    expect(r.bank.ruby).toBe(MAX_SAFE_QUANTITY);
    expect(r.bank.lobster).toBe(3);
    expect(r.stats.pqClears).toBe(1);
  });
});

describe('sanitizePlayer caps and equipment requirements', () => {
  it('clamps xp, gp, quantities and stats to safe integers', () => {
    const s = sanitizePlayer({
      name: 'Cheat',
      xp: { attack: 1e30, strength: Number.MAX_VALUE, defence: 5e8 },
      gp: 1e20,
      inventory: [{ id: 'feathers', qty: 1e25 }],
      bank: { bones: 2 ** 70 },
      stats: { deaths: 1e40, pqClears: 1e18, kills: { goblin: 1e99 } },
      createdAt: 1e300,
    })!;
    expect(s.xp.attack).toBe(MAX_XP);
    expect(s.xp.strength).toBe(MAX_XP);
    expect(s.xp.defence).toBe(MAX_XP);
    expect(s.gp).toBe(MAX_GP);
    expect(s.inventory[0]).toEqual({ id: 'feathers', qty: MAX_SAFE_QUANTITY });
    expect(s.bank.bones).toBe(MAX_SAFE_QUANTITY);
    expect(s.stats.deaths).toBe(MAX_SAFE_QUANTITY);
    expect(s.stats.kills.goblin).toBe(MAX_SAFE_QUANTITY);
    expect(Number.isSafeInteger(s.createdAt)).toBe(true);
    for (const v of [s.gp, s.inventory[0]!.qty, s.bank.bones, s.stats.pqClears]) expect(Number.isSafeInteger(v)).toBe(true);
  });

  it('unequips gear whose level requirement is not met (into the bag)', () => {
    const s = sanitizePlayer({
      name: 'Noob',
      xp: { attack: 0, defence: xpForLevel(12) },
      inventory: [],
      equipment: { weapon: 'rune_weapon', body: 'steel_body', helm: 'mithril_helm', shield: 'bronze_shield' },
    })!;
    expect(s.equipment).toEqual({ body: 'steel_body', shield: 'bronze_shield' });
    expect(countItem(s.inventory, 'rune_weapon')).toBe(1);
    expect(countItem(s.inventory, 'mithril_helm')).toBe(1);
    for (const slot of EQUIP_SLOTS) {
      const id = s.equipment[slot];
      if (id) expect(canEquip(s, id).ok).toBe(true);
    }
  });

  it('unequipped gear goes to the bank when the bag is full', () => {
    const s = sanitizePlayer({
      name: 'Noob',
      xp: {},
      inventory: Array.from({ length: INVENTORY_SIZE }, () => ({ id: 'logs', qty: 1 })),
      bank: { rune_weapon: 2 },
      equipment: { weapon: 'rune_weapon' },
    })!;
    expect(s.equipment.weapon).toBeUndefined();
    expect(s.bank.rune_weapon).toBe(3);
    expect(countItem(s.inventory, 'logs')).toBe(INVENTORY_SIZE);
  });
});

it('swaps staves without duplicating equipment or keeping excess mana', () => {
  const p = player({ equipment: { weapon: 'bronze_weapon' }, inventory: inv(['apprentice_staff', 1], ['elemental_staff', 1]) });
  expect(equip(p, 1).ok).toBe(false);
  const worn = equip(p, 0).player;
  expect(worn.inventory[0]?.id).toBe(p.equipment.weapon);
  const back = equip({ ...worn, mana: 17 }, 0).player;
  expect(back.inventory).toEqual(p.inventory);
  expect(back.equipment).toEqual(p.equipment);
  expect(back.mana).toBe(12);
});

describe('pickupLoot (v4 ground loot) — anti-dupe', () => {
  it('moves exactly what fits from the pile to the bag; picked + left always equals the pile', () => {
    const base = newPlayer('Picker', 0);
    base.inventory = emptyInventory();
    for (let i = 0; i < 26; i++) base.inventory[i] = { id: 'logs', qty: 1 };
    const pile = [{ id: 'bones', qty: 3 }, { id: 'cowhide', qty: 2 }, { id: 'feathers', qty: 7 }];
    const r = pickupLoot(base, pile);
    // bones (stackable) take 1 slot, 1 cowhide takes the last slot; feathers & 1 cowhide stay down.
    expect(r.picked).toEqual([{ id: 'bones', qty: 3 }, { id: 'cowhide', qty: 1 }]);
    expect(r.left).toEqual([{ id: 'cowhide', qty: 1 }, { id: 'feathers', qty: 7 }]);
    expect(countItem(r.player.inventory, 'bones')).toBe(3);
    expect(countItem(r.player.inventory, 'cowhide')).toBe(1);
    expect(base.inventory.filter(Boolean)).toHaveLength(26); // input untouched
    // Picking up the leftovers with a full bag changes nothing.
    const again = pickupLoot(r.player, r.left);
    expect(again.picked).toEqual([]);
    expect(again.player).toBe(r.player);
    expect(again.left).toEqual(r.left);
  });

  it('ignores unknown ids and invalid quantities (never mints items)', () => {
    const p = newPlayer('X', 0);
    const r = pickupLoot(p, [{ id: 'nope', qty: 5 }, { id: 'bones', qty: -2 }, { id: 'bones', qty: 1.5 }, { id: 'bones', qty: Number.NaN }, { id: '__proto__', qty: 1 }]);
    expect(r.picked).toEqual([]);
    expect(r.left).toEqual([]);
    expect(r.player).toBe(p);
  });
});
