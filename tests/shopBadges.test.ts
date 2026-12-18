// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import GearShopTab from '../src/components/tabs/GearShopTab.tsx';
import type { GameApi } from '../src/game/useGameState.ts';
import { newPlayer } from '../src/engine/player.ts';
import { xpForLevel } from '../src/engine/xp.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

function renderShop(mining: number) {
  const player = newPlayer('Shopper', 0);
  player.xp.mining = xpForLevel(mining);
  const game = { player, setPlayer: () => undefined, toast: () => undefined } as unknown as GameApi;
  const el = document.createElement('div');
  root = createRoot(el);
  act(() => root!.render(createElement(GearShopTab, { game })));
  return el;
}

const rowFor = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll('div')].find((d) => d.querySelector(':scope > div > .text-sm')?.textContent === name) ?? null;

describe('shop requirement badges', () => {
  it('marks pickaxes a Lv 1 miner cannot use yet', () => {
    const el = renderShop(1);
    expect(rowFor(el, 'Bronze Pickaxe')?.querySelector('.req-badge')).toBeNull();
    expect(rowFor(el, 'Iron Pickaxe')?.querySelector('.req-badge')?.textContent).toBe('Requires Mining Lv 10');
    expect(rowFor(el, 'Rune Pickaxe')?.querySelector('.req-badge')?.textContent).toBe('Requires Mining Lv 60');
  });

  it('drops the badge once the level is met', () => {
    const el = renderShop(10);
    expect(rowFor(el, 'Iron Pickaxe')?.querySelector('.req-badge')).toBeNull();
    expect(rowFor(el, 'Steel Pickaxe')?.querySelector('.req-badge')?.textContent).toBe('Requires Mining Lv 25');
  });

  it('marks gear too', () => {
    const el = renderShop(1);
    const weapons = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Weapons')!;
    act(() => weapons.click());
    const badges = [...el.querySelectorAll('.req-badge')].map((b) => b.textContent);
    expect(badges.length).toBeGreaterThan(0);
    expect(badges.every((t) => /^Requires (Attack|Defence|Strength|Magic) Lv \d+$/.test(t ?? ''))).toBe(true);
  });
});
