import { addItem, capacityFor, countItem, freeSlots, MAX_SAFE_QUANTITY, removeAt, removeItem, safeAdd } from './inventory.ts';
import { getItem, isItem, sellPrice, type EquipSlot } from './items.ts';
import { level, maxMana, MAX_GP, type Player } from './player.ts';
import type { SkillId } from './xp.ts';

export interface ActionResult {
  player: Player;
  ok: boolean;
  message: string;
}

const fail = (player: Player, message: string): ActionResult => ({ player, ok: false, message });

/** How many more of `id` the bank can hold before hitting MAX_SAFE_QUANTITY. */
export function bankRoom(p: Player, id: string): number {
  return Math.max(0, MAX_SAFE_QUANTITY - (p.bank[id] ?? 0));
}

/**
 * Add items to a bank record without overflowing. Returns the new bank and how
 * many were actually stored (the rest is reported as `overflow`).
 */
export function addToBank(bank: Record<string, number>, id: string, qty: number): { bank: Record<string, number>; added: number; overflow: number } {
  const want = Number.isSafeInteger(qty) && qty > 0 ? qty : 0;
  if (!isItem(id) || want <= 0) return { bank, added: 0, overflow: want };
  const have = bank[id] ?? 0;
  const n = Math.min(want, Math.max(0, MAX_SAFE_QUANTITY - have));
  if (n <= 0) return { bank, added: 0, overflow: want };
  return { bank: { ...bank, [id]: have + n }, added: n, overflow: want - n };
}

// ---------------------------------------------------------------- Bank

/** Deposit qty ('all' = every matching item in the bag) of the item in `slot`. */
export function deposit(p: Player, slot: number, qty: number | 'all'): ActionResult {
  const s = p.inventory[slot];
  if (!s) return fail(p, 'Nothing there.');
  const id = s.id;
  const total = countItem(p.inventory, id);
  const asked = qty === 'all' ? total : Math.min(Math.max(0, Math.floor(qty)), total);
  if (!(asked > 0)) return fail(p, 'Nothing to deposit.');
  const want = Math.min(asked, bankRoom(p, id));
  if (want <= 0) return fail(p, 'Your bank can\u2019t hold any more of that.');
  // Remove from the clicked slot first, then elsewhere.
  let inv = p.inventory;
  const first = removeAt(inv, slot, want);
  inv = first.inv;
  let removed = first.removed;
  if (removed < want) {
    const rest = removeItem(inv, id, want - removed);
    inv = rest.inv;
    removed += rest.removed;
  }
  const sum = safeAdd(p.bank[id] ?? 0, removed);
  if (sum === null) return fail(p, 'Your bank can\u2019t hold any more of that.');
  const bank = { ...p.bank, [id]: sum };
  return { player: { ...p, inventory: inv, bank }, ok: true, message: `Deposited ${removed} \u00d7 ${getItem(id).name}.` };
}

export function depositInventory(p: Player): ActionResult {
  const bank = { ...p.bank };
  const inventory = p.inventory.slice();
  let n = 0;
  let kept = 0;
  for (let i = 0; i < inventory.length; i++) {
    const s = inventory[i];
    if (!s) continue;
    const sum = safeAdd(bank[s.id] ?? 0, s.qty);
    if (sum === null) {
      kept++; // would overflow the bank: leave it in the bag
      continue;
    }
    bank[s.id] = sum;
    inventory[i] = null;
    n++;
  }
  if (n === 0) return fail(p, kept ? 'Your bank can\u2019t hold any more of that.' : 'Your inventory is empty.');
  return {
    player: { ...p, inventory, bank },
    ok: true,
    message: kept ? 'Deposited what your bank could hold.' : 'Deposited your inventory.',
  };
}

/** Withdraw, capped by free inventory slots. Never creates items. */
export function withdraw(p: Player, id: string, qty: number | 'all'): ActionResult {
  const have = Object.hasOwn(p.bank, id) ? p.bank[id] : 0;
  if (!isItem(id) || !Number.isSafeInteger(have) || have <= 0) return fail(p, 'You have none of that banked.');
  const want = qty === 'all' ? have : Math.min(have, Math.max(0, Math.floor(qty)));
  const cap = capacityFor(p.inventory, id);
  const n = Math.min(want, cap);
  if (n <= 0) return fail(p, 'Your inventory is full.');
  const res = addItem(p.inventory, id, n);
  const bank = { ...p.bank };
  const left = have - res.added;
  if (left > 0) bank[id] = left;
  else delete bank[id];
  const msg = res.added < want ? `Withdrew ${res.added} (inventory full).` : `Withdrew ${res.added} \u00d7 ${getItem(id).name}.`;
  return { player: { ...p, inventory: res.inv, bank }, ok: true, message: msg };
}

// ---------------------------------------------------------------- Equipment

/** The level requirement of an item the player does not meet yet (null if met / none). */
export function unmetRequirement(p: Player, id: string): { skill: SkillId; level: number } | null {
  const def = getItem(id);
  return def.req && level(p, def.req.skill) < def.req.level ? def.req : null;
}

export function canEquip(p: Player, id: string): { ok: boolean; reason?: string } {
  const def = getItem(id);
  if (!def.slot) return { ok: false, reason: 'You can\u2019t wear that.' };
  if (def.req && level(p, def.req.skill) < def.req.level) {
    const skill = def.req.skill[0].toUpperCase() + def.req.skill.slice(1);
    return { ok: false, reason: `You need ${skill} level ${def.req.level} to equip that.` };
  }
  return { ok: true };
}

function withEquipment(p: Player, equipment: Player['equipment']): Player {
  const next = { ...p, equipment };
  return { ...next, mana: Math.min(next.mana, maxMana(next)) };
}

export function equip(p: Player, slot: number): ActionResult {
  const s = p.inventory[slot];
  if (!s) return fail(p, 'Nothing there.');
  const def = getItem(s.id);
  const check = canEquip(p, s.id);
  if (!check.ok || !def.slot) return fail(p, check.reason ?? 'Cannot equip.');
  const inv = p.inventory.slice();
  const old = p.equipment[def.slot];
  inv[slot] = old ? { id: old, qty: 1 } : null;
  return {
    player: withEquipment({ ...p, inventory: inv }, { ...p.equipment, [def.slot]: s.id }),
    ok: true,
    message: `You equip the ${def.name}.`,
  };
}

export function unequip(p: Player, slot: EquipSlot): ActionResult {
  const id = p.equipment[slot];
  if (!id) return fail(p, 'Nothing equipped there.');
  if (freeSlots(p.inventory) <= 0) return fail(p, 'Your inventory is full.');
  const res = addItem(p.inventory, id, 1);
  const equipment = { ...p.equipment };
  delete equipment[slot];
  return { player: withEquipment({ ...p, inventory: res.inv }, equipment), ok: true, message: `You remove the ${getItem(id).name}.` };
}

// ---------------------------------------------------------------- Shop

export interface ShopEntry {
  id: string;
  price: number;
}

export const SHOP_STOCK: ShopEntry[] = [
  'bread', 'shrimp', 'trout',
  'bronze_weapon', 'bronze_shield', 'bronze_helm', 'bronze_body', 'bronze_legs',
  'iron_weapon', 'iron_shield', 'iron_helm', 'iron_body', 'iron_legs',
  'steel_weapon', 'steel_shield', 'steel_helm', 'steel_body', 'steel_legs',
  'mithril_weapon', 'mithril_shield', 'mithril_helm',
  'adamant_weapon', 'adamant_shield', 'adamant_helm', 'adamant_body', 'adamant_legs',
  'rune_weapon', 'rune_shield', 'rune_helm', 'rune_body', 'rune_legs',
  'apprentice_staff', 'elemental_staff', 'runic_staff',
  'bronze_pickaxe', 'iron_pickaxe', 'steel_pickaxe', 'mithril_pickaxe', 'rune_pickaxe',
  'shortbow', 'oak_bow', 'willow_bow', 'yew_bow', 'magic_bow',
].map((id) => ({ id, price: getItem(id).value }));

export function buy(p: Player, id: string, qty = 1): ActionResult {
  const entry = SHOP_STOCK.find((e) => e.id === id);
  if (!entry) return fail(p, 'The shop doesn\u2019t sell that.');
  qty = Math.floor(qty);
  if (!(qty > 0) || !Number.isFinite(qty)) return fail(p, 'Invalid amount.');
  const affordable = Math.floor(p.gp / entry.price);
  const n = Math.min(qty, affordable, capacityFor(p.inventory, id));
  if (affordable <= 0) return fail(p, 'You don\u2019t have enough coins.');
  if (n <= 0) return fail(p, 'Your inventory is full.');
  const res = addItem(p.inventory, id, n);
  const cost = res.added * entry.price;
  return {
    player: { ...p, inventory: res.inv, gp: p.gp - cost },
    ok: true,
    message: `Bought ${res.added} \u00d7 ${getItem(id).name} for ${cost} gp.`,
  };
}

export function sell(p: Player, slot: number, qty: number | 'all' = 1): ActionResult {
  const s = p.inventory[slot];
  if (!s) return fail(p, 'Nothing there.');
  const id = s.id;
  const total = countItem(p.inventory, id);
  const asked = qty === 'all' ? total : Math.min(total, Math.max(0, Math.floor(qty)));
  if (!(asked > 0)) return fail(p, 'Nothing to sell.');
  const price = sellPrice(id);
  const room = Math.max(0, MAX_GP - p.gp);
  const want = price > 0 ? Math.min(asked, Math.floor(room / price)) : asked;
  if (want <= 0) return fail(p, 'You can\u2019t carry any more coins.');
  let inv = p.inventory;
  const first = removeAt(inv, slot, want);
  inv = first.inv;
  let removed = first.removed;
  if (removed < want) {
    const rest = removeItem(inv, id, want - removed);
    inv = rest.inv;
    removed += rest.removed;
  }
  const gain = removed * price;
  return {
    player: { ...p, inventory: inv, gp: p.gp + gain },
    ok: true,
    message: `Sold ${removed} \u00d7 ${getItem(id).name} for ${gain} gp.`,
  };
}

// ---------------------------------------------------------------- Rewards

/** Credit coins without overflowing the pouch. */
export function addGp(p: Player, gp: number): Player {
  const n = Number.isSafeInteger(gp) && gp > 0 ? gp : 0;
  return n ? { ...p, gp: Math.min(MAX_GP, p.gp + n) } : p;
}

/**
 * Party Quest victory chest: items go to the bag, overflow to the bank (capped),
 * coins are capped, and the clear is counted.
 */
export function grantPQLoot(p: Player, loot: { gp: number; items: { id: string; qty: number }[] }): Player {
  let inv = p.inventory;
  let bank = p.bank;
  for (const it of loot.items) {
    const r = addItem(inv, it.id, it.qty);
    inv = r.inv;
    if (r.leftover > 0) bank = addToBank(bank, it.id, r.leftover).bank;
  }
  const next = addGp({ ...p, inventory: inv, bank }, loot.gp);
  return { ...next, stats: { ...next.stats, pqClears: Math.min(MAX_SAFE_QUANTITY, next.stats.pqClears + 1) } };
}

/**
 * Pick up a ground-loot pile: adds what fits to the bag and returns what is left on the ground.
 * Never creates items (unknown ids / bad quantities are dropped from the pile).
 */
export function pickupLoot(p: Player, items: { id: string; qty: number }[]): {
  player: Player;
  picked: { id: string; qty: number }[];
  left: { id: string; qty: number }[];
} {
  let inv = p.inventory;
  const picked: { id: string; qty: number }[] = [];
  const left: { id: string; qty: number }[] = [];
  for (const it of items) {
    if (!isItem(it.id) || !Number.isSafeInteger(it.qty) || it.qty <= 0) continue;
    const r = addItem(inv, it.id, it.qty);
    inv = r.inv;
    if (r.added > 0) picked.push({ id: it.id, qty: r.added });
    if (r.leftover > 0) left.push({ id: it.id, qty: r.leftover });
  }
  return { player: picked.length ? { ...p, inventory: inv } : p, picked, left };
}

/** Return null so the caller can roll back if both storage destinations are full. */
export function storeItem(p: Player, id: string): Player | null {
  const bag = addItem(p.inventory, id, 1);
  if (bag.added) return { ...p, inventory: bag.inv };
  const result = addToBank(p.bank, id, 1);
  return result.added ? { ...p, bank: result.bank } : null;
}
