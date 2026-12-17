import { getItem, isItem } from './items.ts';

export const INVENTORY_SIZE = 28;
/** Hard cap for any single stack / bank entry / coin pouch (anti-overflow, anti-dupe). */
export const MAX_SAFE_QUANTITY = 999_999_999;

/** True for a whole number in [0, MAX_SAFE_QUANTITY]. */
export function isValidQuantity(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= MAX_SAFE_QUANTITY;
}

/** Clamp an untrusted number to a whole quantity in [0, MAX_SAFE_QUANTITY]. */
export function clampQuantity(n: unknown): number {
  if (typeof n !== 'number' || Number.isNaN(n) || n <= 0) return 0;
  if (n >= MAX_SAFE_QUANTITY) return MAX_SAFE_QUANTITY;
  return Math.floor(n);
}

/** a + b, or null if the sum would exceed MAX_SAFE_QUANTITY (or inputs are invalid). */
export function safeAdd(a: number, b: number): number | null {
  if (!isValidQuantity(a) || !isValidQuantity(b)) return null;
  const sum = a + b;
  return sum <= MAX_SAFE_QUANTITY ? sum : null;
}

export interface ItemStack {
  id: string;
  qty: number;
}
export type Inventory = (ItemStack | null)[];

export function emptyInventory(): Inventory {
  return Array.from({ length: INVENTORY_SIZE }, () => null);
}

export function freeSlots(inv: Inventory): number {
  return inv.filter((s) => s === null).length;
}

export function usedSlots(inv: Inventory): number {
  return INVENTORY_SIZE - freeSlots(inv);
}

export function countItem(inv: Inventory, id: string): number {
  return inv.reduce((n, s) => (s && s.id === id ? n + s.qty : n), 0);
}

/** How many of `id` could be added right now. */
export function capacityFor(inv: Inventory, id: string): number {
  const def = getItem(id);
  if (def.stackable) {
    const stack = inv.find((s) => s?.id === id);
    if (stack) return Math.max(0, MAX_SAFE_QUANTITY - stack.qty);
    return freeSlots(inv) > 0 ? MAX_SAFE_QUANTITY : 0;
  }
  return freeSlots(inv);
}

export interface AddResult {
  inv: Inventory;
  added: number;
  leftover: number;
}

/** Add items. Never mutates input. Adds as many as fit; reports leftovers. */
export function addItem(inv: Inventory, id: string, qty = 1): AddResult {
  if (!(qty > 0) || !Number.isFinite(qty)) return { inv, added: 0, leftover: 0 };
  qty = clampQuantity(qty);
  if (!isItem(id) || qty <= 0) return { inv, added: 0, leftover: qty };
  const def = getItem(id);
  const next = inv.slice();
  if (def.stackable) {
    const idx = next.findIndex((s) => s?.id === id);
    if (idx >= 0) {
      const room = Math.max(0, MAX_SAFE_QUANTITY - next[idx]!.qty);
      const n = Math.min(qty, room);
      if (n <= 0) return { inv, added: 0, leftover: qty };
      next[idx] = { id, qty: next[idx]!.qty + n };
      return { inv: next, added: n, leftover: qty - n };
    }
    const empty = next.indexOf(null);
    if (empty < 0) return { inv, added: 0, leftover: qty };
    next[empty] = { id, qty };
    return { inv: next, added: qty, leftover: 0 };
  }
  let added = 0;
  for (let i = 0; i < next.length && added < qty; i++) {
    if (next[i] === null) {
      next[i] = { id, qty: 1 };
      added++;
    }
  }
  return { inv: next, added, leftover: qty - added };
}

export interface RemoveResult {
  inv: Inventory;
  removed: number;
}

/** Remove up to qty of an item (from the last slots first, like a real bag). */
export function removeItem(inv: Inventory, id: string, qty = 1): RemoveResult {
  const want = clampQuantity(qty);
  const next = inv.slice();
  let remaining = want;
  for (let i = next.length - 1; i >= 0 && remaining > 0; i--) {
    const s = next[i];
    if (!s || s.id !== id) continue;
    const take = Math.min(s.qty, remaining);
    remaining -= take;
    next[i] = s.qty - take > 0 ? { id, qty: s.qty - take } : null;
  }
  return { inv: next, removed: want - remaining };
}

/** Remove up to qty from a specific slot. */
export function removeAt(inv: Inventory, slot: number, qty = 1): RemoveResult & { id: string | null } {
  const s = inv[slot];
  if (!s) return { inv, removed: 0, id: null };
  const take = Math.min(s.qty, clampQuantity(qty));
  const next = inv.slice();
  next[slot] = s.qty - take > 0 ? { id: s.id, qty: s.qty - take } : null;
  return { inv: next, removed: take, id: s.id };
}

/** First slot holding an item that matches the predicate. */
export function findSlot(inv: Inventory, pred: (id: string) => boolean): number {
  return inv.findIndex((s) => s !== null && pred(s.id));
}
