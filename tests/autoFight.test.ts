// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useGameState, type GameApi } from '../src/game/useGameState.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';
import { xpForLevel } from '../src/engine/xp.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function strongPlayer(): Player {
  const p = newPlayer('Hero', 0);
  for (const s of ['attack', 'strength', 'defence', 'hitpoints'] as const) p.xp[s] = xpForLevel(99);
  p.hp = 99;
  p.equipment = { weapon: 'rune_weapon' };
  return p;
}

describe('Auto-Fight toggle during respawn wait (regression: stuck in idle combat)', () => {
  let root: Root;
  let container: HTMLDivElement;
  let game: GameApi;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    container = document.createElement('div');
    root = createRoot(container);
    const initial = strongPlayer();
    function Harness() {
      game = useGameState(initial, () => undefined);
      return null;
    }
    act(() => root.render(createElement(Harness)));
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  /** Fight the first spawn until it dies; leaves us in the respawn wait. */
  function killFirstSpawn() {
    const key = game.spawns[0].key;
    act(() => game.target(key));
    expect(game.activity.type).toBe('combat');
    for (let i = 0; i < 200 && !game.spawns.find((s) => s.key === key)!.dead; i++) {
      act(() => vi.advanceTimersByTime(1800));
    }
    expect(game.spawns.find((s) => s.key === key)!.dead).toBe(true);
    return key;
  }

  it('turning Auto-Fight off while waiting for a respawn stops combat immediately', () => {
    const key = killFirstSpawn();
    // Auto-Fight on: still in combat, waiting for the respawn.
    expect(game.autoFight).toBe(true);
    expect(game.activity.type).toBe('combat');
    expect(game.targetKey).toBe(key);

    act(() => game.setAutoFight(false));
    expect(game.autoFight).toBe(false);
    expect(game.activity.type).toBe('idle');
    expect(game.targetKey).toBeNull();

    // The respawn must not drag us back into combat.
    act(() => vi.advanceTimersByTime(10_000));
    expect(game.spawns.find((s) => s.key === key)!.dead).toBe(false);
    expect(game.activity.type).toBe('idle');
  });

  it('with Auto-Fight on, the respawned monster is re-engaged', () => {
    const key = killFirstSpawn();
    for (let i = 0; i < 60 && game.spawns.find((s) => s.key === key)!.dead; i++) act(() => vi.advanceTimersByTime(100));
    expect(game.spawns.find((s) => s.key === key)!.dead).toBe(false);
    expect(game.activity.type).toBe('combat');
    expect(game.targetKey).toBe(key);
  });
});
