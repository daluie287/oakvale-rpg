// @vitest-environment jsdom
/**
 * v4 Phase 1 game-state wiring: smelting/forging activities, Ranged arrows, auto-loot vs ground-loot piles,
 * rare-drop loot beams and Master Thorne's Slayer tasks / reward shop.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GROUND_LOOT_MS, spawnPosition, useGameState, type GameApi } from '../src/game/useGameState.ts';
import { TICK_MS } from '../src/engine/combat.ts';
import { addItem, countItem, emptyInventory } from '../src/engine/inventory.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';
import { defaultSlayerState } from '../src/engine/slayer.ts';
import { xpForLevel } from '../src/engine/xp.ts';
import { MONSTER_SLOTS, localToWorld } from '../src/world/navigation.ts';
import CombatTab from '../src/components/tabs/CombatTab.tsx';
import { RARE_BANNER_MS, useRareBanner } from '../src/lib/useRareBanner.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function hero(over: Partial<Player> = {}): Player {
  const p = newPlayer('Hero', 0);
  for (const s of ['attack', 'strength', 'defence', 'hitpoints'] as const) p.xp[s] = xpForLevel(99);
  p.hp = 99;
  p.equipment = { weapon: 'rune_weapon' };
  p.inventory = emptyInventory();
  return { ...p, ...over };
}

let root: Root | null = null;
let game: GameApi;
let saved: Player | null = null;

/** Math.random alternates 0.001 / 0.999: every roll succeeds and every damage / quantity roll is the max. */
function mount(initial: Player, random: () => number = alternating()) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.spyOn(Math, 'random').mockImplementation(random);
  const container = document.createElement('div');
  root = createRoot(container);
  function Harness() {
    game = useGameState(initial, (p) => void (saved = p));
    return null;
  }
  act(() => root!.render(createElement(Harness)));
}

function alternating() {
  let i = 0;
  return () => (i++ % 2 === 0 ? 0.001 : 0.999);
}

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  saved = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('smithing activity', () => {
  it('smelts one bar per tick and stops cleanly when out of ore', () => {
    const p = hero();
    p.inventory = addItem(emptyInventory(), 'copper_ore', 3).inv;
    mount(p);
    act(() => game.smelt('bronze_bar'));
    expect(game.activity).toEqual({ type: 'smith', mode: 'smelt', recipeId: 'bronze_bar' });
    advance(TICK_MS * 3 + 200);
    expect(countItem(game.player.inventory, 'bronze_bar')).toBe(3);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
    expect(game.player.xp.smithing).toBe(18 * 3);
    expect(game.player.stats.itemsSmithed).toBe(3);
    expect(game.activity.type).toBe('idle');
    expect(game.fx.some((f) => f.kind === 'xp' && f.text === '+18 Smith')).toBe(true);
    expect(saved?.xp.smithing).toBe(54);
  });

  it('forges at the anvil and refuses what it cannot make', () => {
    const p = hero();
    p.xp.smithing = xpForLevel(20);
    p.inventory = addItem(emptyInventory(), 'iron_bar', 2).inv;
    mount(p);
    act(() => game.forge('iron_body'));
    expect(game.activity.type).toBe('idle');
    expect(game.toasts.at(-1)?.text).toMatch(/Smithing level|Iron Bar/);
    act(() => game.forge('iron_pickaxe'));
    advance(TICK_MS + 100);
    expect(countItem(game.player.inventory, 'iron_pickaxe')).toBe(1);
    expect(game.activity.type).toBe('idle');
    act(() => game.smelt('rune_bar'));
    expect(game.toasts.at(-1)?.text).toBe('You need Smithing level 75.');
    act(() => game.smelt('nope'));
    expect(game.activity.type).toBe('idle');
  });
});

describe('Ranged combat', () => {
  it('a wielded bow fires arrows (arrow fx + arrowVfx) and trains Ranged', () => {
    const p = hero({ equipment: { weapon: 'magic_bow' } });
    p.xp.ranged = xpForLevel(40);
    mount(p);
    act(() => game.target(game.spawns[2].key)); // cow
    advance(TICK_MS);
    const arrow = game.fx.find((f) => f.kind === 'arrow');
    expect(arrow?.arrowVfx).toMatchObject({ targetKey: game.spawns[2].key, hit: true, relation: 'disadvantage' });
    expect(game.arrowVfx).toEqual(arrow?.arrowVfx);
    expect(game.player.xp.ranged).toBeGreaterThan(p.xp.ranged);
    expect(game.player.xp.attack).toBe(p.xp.attack);
  });
});

describe('auto-loot & ground loot', () => {
  it('auto-loot is on by default: drops go straight to the bag, no piles', () => {
    mount(hero());
    expect(game.autoLoot).toBe(true);
    act(() => game.target(game.spawns[0].key)); // chicken
    advance(TICK_MS);
    expect(game.spawns[0].dead).toBe(true);
    expect(countItem(game.player.inventory, 'bones')).toBe(1);
    expect(game.groundLoot).toEqual([]);
  });

  it('auto-loot off: drops become a pile where the monster fell; pickup / walk-over collects it', () => {
    mount(hero());
    act(() => game.setAutoLoot(false));
    expect(game.player.autoLoot).toBe(false);
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    expect(countItem(game.player.inventory, 'bones')).toBe(0);
    expect(game.groundLoot).toHaveLength(1);
    const pile = game.groundLoot[0];
    expect(pile.key).toMatch(/^loot:/);
    expect(pile.zone).toBe('farm');
    // v5: piles carry full overworld coordinates (farm chunk origin + the monster's slot).
    expect(pile.pos).toEqual(localToWorld('farm', { x: MONSTER_SLOTS[0][0], z: MONSTER_SLOTS[0][1] }));
    expect(pile.items.map((i) => i.id).sort()).toEqual(['bones', 'feathers', 'raw_chicken']);
    expect(game.player.gp).toBeGreaterThan(0); // coins still go to the pouch
    act(() => void game.pickupGroundLoot(pile.key));
    expect(game.groundLoot).toEqual([]);
    expect(countItem(game.player.inventory, 'bones')).toBe(1);
    expect(countItem(game.player.inventory, 'feathers')).toBe(10);

    // Walking onto a pile (scene arrival) also picks it up.
    advance(5000); // respawn
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    const second = game.groundLoot[0];
    act(() => game.arrive(second.key));
    expect(game.groundLoot).toEqual([]);
    expect(countItem(game.player.inventory, 'bones')).toBe(2);
  });

  it('a full bag leaves the rest on the ground; piles expire and are cleared on zone change', () => {
    const p = hero({ autoLoot: false });
    p.inventory = p.inventory.map((_, i) => (i < 27 ? { id: 'logs', qty: 1 } : null));
    mount(p);
    act(() => game.setAutoFight(false));
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    const pile = game.groundLoot[0];
    act(() => void game.pickupGroundLoot(pile.key));
    expect(game.groundLoot).toHaveLength(1);
    expect(game.groundLoot[0].items.length).toBe(pile.items.length - 1);
    expect(game.toasts.some((t) => /still on the ground/.test(t.text))).toBe(true);
    act(() => void game.pickupGroundLoot(pile.key));
    expect(game.toasts.at(-1)?.text).toBe('Your inventory is full.');
    advance(GROUND_LOOT_MS + 200);
    expect(game.groundLoot).toEqual([]);
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS * 4); // a swing may miss (alternating rng parity); auto-fight is off so it stops after the kill
    expect(game.groundLoot).toHaveLength(1);
    act(() => game.setZone('woods'));
    expect(game.groundLoot).toEqual([]);
  });

  it('rare drops fire a loot beam (on the monster with auto-loot, on the pile without)', () => {
    mount(hero());
    act(() => game.setZone('crypt'));
    const skel = game.spawns[0];
    expect(skel.monsterId).toBe('skeleton');
    act(() => game.target(skel.key));
    advance(TICK_MS * 2);
    expect(game.spawns[0].dead).toBe(true);
    expect(countItem(game.player.inventory, 'amulet_of_power')).toBe(1);
    expect(game.lootBeamVfx).toMatchObject({ anchor: skel.key, itemId: 'amulet_of_power', rare: true });
    expect(game.fx.some((f) => f.kind === 'lootBeam' && f.lootBeam?.itemId === 'amulet_of_power')).toBe(true);
    expect(game.toasts.some((t) => t.text === 'Rare drop: Amulet of Power!')).toBe(true);
  });

  it('regression: a full 28-slot bag with auto-loot on drops the overflow (incl. rare drops) to the ground — never destroys it', () => {
    const p = hero();
    p.inventory = p.inventory.map(() => ({ id: 'logs', qty: 1 }));
    expect(p.inventory).toHaveLength(28);
    mount(p);
    act(() => game.setZone('crypt'));
    const skel = game.spawns[0];
    act(() => game.target(skel.key));
    advance(TICK_MS * 2);
    expect(game.spawns[0].dead).toBe(true);
    expect(countItem(game.player.inventory, 'amulet_of_power')).toBe(0);
    expect(game.groundLoot).toHaveLength(1);
    const pile = game.groundLoot[0];
    expect(pile.items.map((i) => i.id)).toContain('amulet_of_power');
    expect(pile.rare).toBe(true);
    // The beam marks the pile, where the drop really is.
    expect(game.lootBeamVfx).toMatchObject({ anchor: pile.key, itemId: 'amulet_of_power', rare: true });
    expect(game.toasts.some((t) => t.text === 'Rare drop: Amulet of Power!')).toBe(true);
    expect(game.toasts.some((t) => /dropped to the ground/.test(t.text))).toBe(true);
    // Make room and pick it up.
    act(() => game.setPlayer((pl) => ({ ...pl, inventory: pl.inventory.map((s, i) => (i < 8 ? null : s)) })));
    act(() => void game.pickupGroundLoot(pile.key));
    expect(countItem(game.player.inventory, 'amulet_of_power')).toBe(1);
    expect(game.groundLoot).toEqual([]);
  });

  it('regression: expired piles cannot be collected even before the sweep removes them', () => {
    mount(hero({ autoLoot: false }));
    act(() => game.setAutoFight(false));
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    const pile = game.groundLoot[0];
    expect(pile).toBeDefined();
    // Jump the clock past expiry without letting the 100 ms loop run.
    vi.setSystemTime(pile.expiresAt);
    let got = true;
    act(() => void (got = game.pickupGroundLoot(pile.key)));
    expect(got).toBe(false);
    expect(countItem(game.player.inventory, 'bones')).toBe(0);
    expect(game.groundLoot).toEqual([]);
  });

  it('regression: re-selecting the current zone keeps ground loot, the beam and the fight', () => {
    mount(hero({ autoLoot: false }));
    act(() => game.setAutoFight(false));
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    expect(game.groundLoot).toHaveLength(1);
    const before = game.groundLoot;
    const msgs = game.messages.length;
    act(() => game.setZone('farm'));
    expect(game.zone).toBe('farm');
    expect(game.groundLoot).toBe(before);
    expect(game.messages.length).toBe(msgs); // no "You travel to …"
  });

  it('regression: the current lodestone is marked and same-region and cross-region travel preserve piles', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    vi.spyOn(Math, 'random').mockImplementation(alternating());
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    function Harness() {
      game = useGameState(hero({ autoLoot: false }), () => undefined);
      return createElement(CombatTab, { game, use3D: false, onWebGLFail: () => undefined });
    }
    act(() => root!.render(createElement(Harness)));
    act(() => game.setAutoFight(false));
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    expect(game.groundLoot).toHaveLength(1);
    const open = host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
    const destination = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="fast-travel"] button')]
      .find(b => b.textContent?.includes(name))!;
    act(() => open.click());
    expect(destination('Oakvale Farm').getAttribute('aria-current')).toBe('location');
    expect(destination('Goblin Woods').hasAttribute('aria-current')).toBe(false);
    act(() => destination('Oakvale Farm').click());
    expect(game.teleport?.zone).toBe('farm');
    expect(game.groundLoot).toHaveLength(1);
    act(() => open.click());
    act(() => destination('Goblin Woods').click());
    expect(game.zone).toBe('woods');
    expect(game.groundLoot).toHaveLength(1);
    expect(game.teleport).toMatchObject({ zone: 'woods' });
    act(() => root!.unmount());
    root = null;
    host.remove();
  });

  it('spawnPosition mirrors the SceneManager slot order (bosses centre)', () => {
    expect(spawnPosition('farm', 'farm-1-giant_rat')).toEqual({ x: MONSTER_SLOTS[1][0], z: MONSTER_SLOTS[1][1] });
    expect(spawnPosition('peak', 'peak-1-emberfang')).toEqual({ x: 0, z: -4.4 });
  });
});

describe('rare-drop banner', () => {
  it('regression: shows for a rare beam, hides after the timeout, and clears immediately when the beam is cleared (zone change)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let banner: ReturnType<typeof useRareBanner> = null;
    const container = document.createElement('div');
    root = createRoot(container);
    const show = (beam: Parameters<typeof useRareBanner>[0]) => {
      function H() {
        banner = useRareBanner(beam);
        return null;
      }
      act(() => root!.render(createElement(H)));
    };
    show({ id: 1, itemId: 'amulet_of_power', rare: true });
    expect(banner).toEqual({ id: 1, name: 'Amulet of Power' });
    show(null); // zone change clears lootBeamVfx before the timer fires
    expect(banner).toBeNull();
    advance(RARE_BANNER_MS + 10);
    expect(banner).toBeNull();
    show({ id: 2, itemId: 'demon_blade', rare: true });
    expect(banner).toMatchObject({ id: 2 });
    advance(RARE_BANNER_MS + 10);
    expect(banner).toBeNull();
  });
});

describe('Slayer via Master Thorne', () => {
  it('takes a task, counts kills, and spends points in the reward shop', () => {
    mount(hero({ slayer: { ...defaultSlayerState(), points: 50 } }));
    let ok = false;
    act(() => void (ok = game.takeSlayerTask()));
    expect(ok).toBe(true);
    const task = game.player.slayer.active!;
    expect(['lesser_demon']).toContain(task.monsterId);
    act(() => void (ok = game.takeSlayerTask()));
    expect(ok).toBe(false);
    act(() => void (ok = game.buySlayerItem('rare_drop_charm')));
    expect(ok).toBe(true);
    expect(game.player.slayer).toMatchObject({ points: 10, unlockedCharm: true });
    act(() => void (ok = game.buySlayerItem('xp_lamp')));
    expect(ok).toBe(false);
    expect(game.toasts.at(-1)?.text).toBe('You need 20 Slayer Points.');
  });

  it('kills of the task monster report progress in the chat', () => {
    const p = hero({ slayer: { ...defaultSlayerState(), active: { monsterId: 'chicken', target: 6, killed: 0, rewardGp: 10, rewardXp: 10, rewardPoints: 10 } } });
    mount(p);
    act(() => game.target(game.spawns[0].key));
    advance(TICK_MS);
    expect(game.player.slayer.active?.killed).toBe(1);
    expect(game.messages.some((m) => m.text === 'Slayer task: 1 / 6 Chicken.')).toBe(true);
  });
});
