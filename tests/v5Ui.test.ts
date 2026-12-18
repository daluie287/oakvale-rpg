// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import CombatTab from '../src/components/tabs/CombatTab.tsx';
import { drawMinimap } from '../src/components/Minimap.tsx';
import { newPlayer } from '../src/engine/player.ts';
import { REGION_BANNER_MS, useGameState, type GameApi } from '../src/game/useGameState.ts';
import { LODESTONES, regionAt } from '../src/world/overworld.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let game: GameApi;

function mount() {
  const initial = newPlayer('Explorer', 0);
  function World() {
    game = useGameState(initial, () => undefined);
    return createElement(CombatTab, { game, use3D: false, onWebGLFail: vi.fn() });
  }
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(createElement(World)));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('opens a fixed lodestone sheet in 2D and travels even within the current region', () => {
  mount();
  const open = document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  for (const id of ['farm', 'woods', 'crypt', 'peak', 'farm'] as const) {
    act(() => open.click());
    const sheet = document.querySelector('[data-testid="fast-travel"]')!;
    expect(sheet.parentElement).toBe(document.body);
    expect(sheet.matches('.item-sheet.fixed')).toBe(true);
    const rows = [...sheet.querySelectorAll('button:not([aria-label="Close"])')];
    expect(rows.map(b => b.textContent?.replace('Here', ''))).toEqual([
      'Home TeleportOakvale Farm BankLv 3+', 'Goblin WoodsLv 10+', 'Barrows CryptLv 20+', 'Ashen PeakLv 32+',
    ]);
    expect(sheet.querySelector('[aria-current="location"]')?.textContent).toContain('Here');
    act(() => (rows[['farm', 'woods', 'crypt', 'peak'].indexOf(id)] as HTMLButtonElement).click());
    expect(game.teleport?.to).toEqual(LODESTONES[id]);
    expect(game.zone).toBe(id);
    expect(sheet.isConnected).toBe(false);
  }
  expect(document.querySelector('[data-testid="gate-2d"]')?.textContent).toContain('Goblin Woods');
});

it('announces walking and 2D crossings without a teleport and expires the banner', () => {
  vi.useFakeTimers();
  mount();
  const banner = () => document.querySelector('.region-banner');
  act(() => game.regionChange('woods'));
  expect(banner()?.textContent).toBe('Entering Goblin Woods');
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="gate-2d"]')!.click());
  expect(banner()?.textContent).toBe('Entering Oakvale Farm');
  expect(regionAt(game.getWorldPos()!)).toBe('farm');
  expect(game.teleport).toBeNull();
  act(() => { vi.advanceTimersByTime(REGION_BANNER_MS); });
  expect(banner()).toBeNull();
});

it('draws both sides of the Woods border and marks the Farm and Crypt roads', () => {
  const colors = new Set<string>();
  const fillText = vi.fn();
  const ctx = new Proxy({ fillText }, {
    get: (obj, key) => Reflect.get(obj, key) ?? (() => undefined),
    set(obj, key, value) {
      if (key === 'fillStyle') colors.add(value);
      return Reflect.set(obj, key, value);
    },
  }) as unknown as CanvasRenderingContext2D;
  drawMinimap(ctx, 'woods', {
    overworld: true, yaw: 0.4, player: { x: 1, z: 16, facing: 0 },
    monsters: [{ x: 4, z: 16 }], loot: [{ x: -4, z: 16, rare: true }],
  });
  expect(fillText.mock.calls.map(([label]) => label)).toEqual(['F', 'C']);
  for (const color of ['#4f7f34', '#2f4a26', '#e8402c', '#c58cff', '#f2c64a', '#3f7fc8', '#8a5a2e']) {
    expect(colors.has(color)).toBe(true);
  }
});
