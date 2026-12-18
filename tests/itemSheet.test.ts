// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import BagBankTab from '../src/components/tabs/BagBankTab.tsx';
import GearShopTab from '../src/components/tabs/GearShopTab.tsx';
import type { GameApi } from '../src/game/useGameState.ts';
import { emptyInventory } from '../src/engine/inventory.ts';
import { liveSlotSelection } from '../src/lib/selection.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

function setup(Tab: typeof BagBankTab, init: (p: Player) => Player) {
  const toast = vi.fn();
  const state = { player: init({ ...newPlayer('Tester', 0), inventory: emptyInventory(), equipment: {} }) };
  /** Simulates a background change (cooking tick, auto-eat, loot) made outside the tab. */
  let background: (f: (p: Player) => Player) => void = () => {};
  function Harness() {
    const [player, setPlayerState] = useState(state.player);
    const setPlayer = (p: Player) => {
      state.player = p;
      setPlayerState(p);
    };
    background = (f) => setPlayer(f(state.player));
    const game = { player, setPlayer, toast, eat: vi.fn() } as unknown as GameApi;
    return createElement(Tab, { game });
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Harness)));
  return { state, toast, bg: (f: (p: Player) => Player) => act(() => background(f)) };
}

const slotBtn = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(label)) ?? null;
const sheet = () => document.querySelector<HTMLElement>('[data-testid="item-sheet"]');
const sheetBtn = (text: string) => [...(sheet()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === text) ?? null;
const click = (el: Element | null) => {
  expect(el).not.toBeNull();
  act(() => (el as HTMLElement).click());
};

describe('item action sheet (Bag & Bank)', () => {
  it('selecting an inventory item opens a fixed bottom sheet with an Equip button', () => {
    const { state } = setup(BagBankTab, (p) => ({ ...p, inventory: [null, null, { id: 'bronze_helm', qty: 1 }, ...emptyInventory().slice(3)] }));
    expect(sheet()).toBeNull();
    click(slotBtn('Bronze Full Helm'));
    const s = sheet()!;
    expect(s).not.toBeNull();
    // Pinned above the tab bar, outside the scrolling page (portalled to <body>).
    expect(s.classList.contains('fixed')).toBe(true);
    expect(s.classList.contains('item-sheet')).toBe(true);
    expect(s.parentElement).toBe(document.body);
    expect(host!.contains(s)).toBe(false);
    expect(s.getAttribute('role')).toBe('dialog');
    expect(s.textContent).toContain('Bronze Full Helm');
    expect(s.textContent).toContain('Def +2');
    for (const t of ['Equip', 'Deposit 1', 'Deposit All', 'Drop']) expect(sheetBtn(t), t).not.toBeNull();
    // A spacer keeps the page scrollable past the sheet.
    expect(host!.querySelector('[data-testid="item-sheet-spacer"]')).not.toBeNull();

    click(sheetBtn('Equip'));
    expect(state.player.equipment.helm).toBe('bronze_helm');
    expect(state.player.inventory[2]).toBeNull();
    expect(sheet()).toBeNull();
  });

  it('disables Equip with the reason when the level requirement is not met', () => {
    const { state } = setup(BagBankTab, (p) => ({ ...p, inventory: [{ id: 'iron_body', qty: 1 }, ...emptyInventory().slice(1)] }));
    click(slotBtn('Iron Platebody'));
    const btn = [...sheet()!.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Equip'))!;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Equip (Defence 5)');
    expect(sheet()!.querySelector('[data-testid="req-unmet"]')?.textContent).toBe('Requires Defence Lv 5');
    expect(state.player.equipment.body).toBeUndefined();
  });

  it('pickaxes show the auto-use note instead of an Equip button', () => {
    setup(BagBankTab, (p) => ({ ...p, inventory: [{ id: 'bronze_pickaxe', qty: 1 }, ...emptyInventory().slice(1)] }));
    click(slotBtn('Bronze Pickaxe'));
    expect(sheet()!.querySelector('[data-testid="tool-note"]')?.textContent).toMatch(/Used automatically when mining/);
    expect([...sheet()!.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Equip'))).toBe(false);
  });

  it('closes via the X, by tapping the item again, and by tapping outside', () => {
    setup(BagBankTab, (p) => ({ ...p, inventory: [{ id: 'bronze_helm', qty: 1 }, ...emptyInventory().slice(1)] }));
    click(slotBtn('Bronze Full Helm'));
    click(sheet()!.querySelector('[aria-label="Close"]'));
    expect(sheet()).toBeNull();

    click(slotBtn('Bronze Full Helm'));
    expect(sheet()).not.toBeNull();
    click(slotBtn('Bronze Full Helm', host!));
    expect(sheet()).toBeNull();

    click(slotBtn('Bronze Full Helm'));
    click(host!.querySelector('h2'));
    expect(sheet()).toBeNull();
  });

  it('bank selection opens a sheet with Withdraw 1 / 5 / All', () => {
    const { state } = setup(BagBankTab, (p) => ({ ...p, bank: { trout: 9 } }));
    click(slotBtn('Trout'));
    expect(sheet()?.textContent).toContain('Trout');
    for (const t of ['Withdraw 1', 'Withdraw 5', 'Withdraw All']) expect(sheetBtn(t), t).not.toBeNull();
    click(sheetBtn('Withdraw 5'));
    expect(state.player.bank.trout).toBe(4);
    expect(state.player.inventory.filter((s) => s?.id === 'trout')).toHaveLength(5);
    // Only one sheet at a time: picking a bag item replaces the bank sheet.
    click(slotBtn('Trout', host!.querySelector('section')!));
    expect(document.querySelectorAll('[data-testid="item-sheet"]')).toHaveLength(1);
    expect(sheetBtn('Eat (+8)') ?? sheetBtn('Deposit 1')).not.toBeNull();
  });
});

describe('item action sheet (Gear & Shop)', () => {
  const sellSection = () => [...host!.querySelectorAll('section')].find((s) => s.textContent?.startsWith('Sell items'))!;

  it('Sell items opens a sheet with Equip, Sell 1 and Sell All', () => {
    const { state } = setup(GearShopTab, (p) => ({ ...p, gp: 0, inventory: [{ id: 'bronze_body', qty: 1 }, { id: 'logs', qty: 1 }, ...emptyInventory().slice(2)] }));
    click(slotBtn('Bronze Platebody', sellSection()));
    expect(sheet()!.classList.contains('fixed')).toBe(true);
    for (const t of ['Equip', 'Sell 1', 'Sell All']) expect(sheetBtn(t), t).not.toBeNull();
    click(sheetBtn('Equip'));
    expect(state.player.equipment.body).toBe('bronze_body');
    expect(slotBtn('Unequip Bronze Platebody')).not.toBeNull();

    click(slotBtn('Logs', sellSection()));
    expect(sheetBtn('Equip')).toBeNull();
    click(sheetBtn('Sell 1'));
    expect(state.player.gp).toBeGreaterThan(0);
    expect(state.player.inventory.some((s) => s?.id === 'logs')).toBe(false);
  });

  it('tapping an empty equipment slot hints how to equip', () => {
    const { toast } = setup(GearShopTab, (p) => p);
    click(slotBtn('Helm slot empty'));
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Tap gear in your Bag/));
  });
});

describe('action sheet follows the item, not the slot', () => {
  const withSlot0 = (p: Player, id: string | null) => ({ ...p, inventory: [id ? { id, qty: 1 } : null, ...p.inventory.slice(1)] });
  const sellSection = () => [...host!.querySelectorAll('section')].find((s) => s.textContent?.startsWith('Sell items'))!;

  it('liveSlotSelection drops a selection whose slot changed or emptied', () => {
    const inv = [{ id: 'raw_shrimp', qty: 1 }, ...emptyInventory().slice(1)];
    expect(liveSlotSelection(inv, { index: 0, id: 'raw_shrimp' })).toEqual({ index: 0, id: 'raw_shrimp' });
    expect(liveSlotSelection([{ id: 'shrimp', qty: 1 }, ...inv.slice(1)], { index: 0, id: 'raw_shrimp' })).toBeNull();
    expect(liveSlotSelection(emptyInventory(), { index: 0, id: 'raw_shrimp' })).toBeNull();
    expect(liveSlotSelection(inv, null)).toBeNull();
  });

  it('Bag: cooking the selected raw fish closes the sheet instead of retargeting it', () => {
    const { state, bg } = setup(BagBankTab, (p) => withSlot0(p, 'raw_shrimp'));
    click(slotBtn('Raw Shrimp'));
    expect(sheet()?.textContent).toContain('Raw Shrimp');
    bg((p) => withSlot0(p, 'shrimp')); // cooked in the background
    expect(sheet()).toBeNull();
    expect(slotBtn('Shrimp', host!)?.getAttribute('aria-pressed')).toBe('false');
    expect(state.player.inventory[0]?.id).toBe('shrimp');
  });

  it('Bag: an emptied slot closes the sheet and refilling it does not reopen it', () => {
    const { bg } = setup(BagBankTab, (p) => withSlot0(p, 'trout'));
    click(slotBtn('Trout'));
    expect(sheet()).not.toBeNull();
    bg((p) => withSlot0(p, null)); // auto-eat
    expect(sheet()).toBeNull();
    bg((p) => withSlot0(p, 'trout')); // looted another
    expect(sheet()).toBeNull();
  });

  it('Bank: a withdrawn-elsewhere item closes the sheet and does not reopen on re-deposit', () => {
    const { bg } = setup(BagBankTab, (p) => ({ ...p, bank: { trout: 3 } }));
    click(slotBtn('Trout'));
    expect(sheet()).not.toBeNull();
    bg((p) => ({ ...p, bank: {} }));
    expect(sheet()).toBeNull();
    bg((p) => ({ ...p, bank: { trout: 1 } }));
    expect(sheet()).toBeNull();
  });

  it('Sell: the sheet never sells the replacement item', () => {
    const { state, bg } = setup(GearShopTab, (p) => ({ ...withSlot0(p, 'raw_lobster'), gp: 0 }));
    click(slotBtn('Raw Lobster', sellSection()));
    expect(sheetBtn('Sell All')).not.toBeNull();
    bg((p) => withSlot0(p, 'burnt_food'));
    expect(sheet()).toBeNull();
    expect(state.player.inventory[0]?.id).toBe('burnt_food');
    expect(state.player.gp).toBe(0);
  });
});

describe('action sheet focus', () => {
  it('moves focus into the sheet (without scrolling) and back to the slot on close', () => {
    setup(BagBankTab, (p) => ({ ...p, inventory: [{ id: 'bronze_helm', qty: 1 }, ...emptyInventory().slice(1)] }));
    const slot = slotBtn('Bronze Full Helm')!;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    slot.focus();
    click(slot);
    expect(document.activeElement).toBe(sheet());
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    click(sheet()!.querySelector('[aria-label="Close"]'));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(slotBtn('Bronze Full Helm'));
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    focus.mockRestore();
  });

  it('returns focus to the slot even when the tap did not focus it (iOS Safari)', () => {
    setup(BagBankTab, (p) => ({ ...p, inventory: [{ id: 'bronze_helm', qty: 1 }, ...emptyInventory().slice(1)] }));
    (document.activeElement as HTMLElement | null)?.blur();
    click(slotBtn('Bronze Full Helm'));
    expect(document.activeElement).toBe(sheet());
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(slotBtn('Bronze Full Helm'));
  });

  it('does not steal focus from another control that took it', () => {
    setup(BagBankTab, (p) => ({ ...p, bank: { trout: 2 }, inventory: [{ id: 'bronze_helm', qty: 1 }, ...emptyInventory().slice(1)] }));
    click(slotBtn('Bronze Full Helm'));
    const search = host!.querySelector<HTMLInputElement>('input[placeholder="Search bank…"]')!;
    act(() => {
      search.focus();
      search.click();
    });
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(search);
  });
});
