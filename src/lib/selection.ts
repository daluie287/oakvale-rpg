import { useEffect, useState } from 'react';
import type { Inventory } from '../engine/inventory.ts';

/** A selected inventory slot, pinned to the item that was in it when it was tapped. */
export type SlotSelection = { index: number; id: string };

/**
 * The selection if it still points at the same item, else null. Background activity (cooking,
 * auto-eat, loot, a 3D action finishing) can replace or empty the selected slot while its action
 * sheet is open; the sheet must then close instead of acting on whatever is in the slot now.
 */
export function liveSlotSelection(inv: Inventory, sel: SlotSelection | null): SlotSelection | null {
  if (!sel) return null;
  return inv[sel.index]?.id === sel.id ? sel : null;
}

/**
 * Inventory slot selection (index + item id). A selection whose slot no longer holds that item is
 * treated as nothing selected and cleared, so refilling the slot later never reopens the sheet.
 */
export function useSlotSelection(inv: Inventory) {
  const [raw, setRaw] = useState<SlotSelection | null>(null);
  const sel = liveSlotSelection(inv, raw);
  useEffect(() => {
    if (raw && !sel) setRaw(null);
  }, [raw, sel]);
  const select = (index: number | null) => {
    const id = index === null ? undefined : inv[index]?.id;
    setRaw(index === null || !id ? null : { index, id });
  };
  return [sel, select] as const;
}

/** Bank selection by item id; cleared once that item leaves the bank (so it never reopens). */
export function useBankSelection(bank: Record<string, number>) {
  const [raw, setRaw] = useState<string | null>(null);
  const sel = raw && (bank[raw] ?? 0) > 0 ? raw : null;
  useEffect(() => {
    if (raw && !sel) setRaw(null);
  }, [raw, sel]);
  return [sel, setRaw] as const;
}
