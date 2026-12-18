// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { APPROACH_TIMEOUT_MS, gatherAction, gearTints, useGameState, type GameApi } from '../src/game/useGameState.ts';
import { TICK_MS } from '../src/engine/combat.ts';
import { addItem, countItem, emptyInventory } from '../src/engine/inventory.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';
import { xpForLevel } from '../src/engine/xp.ts';
import { PLAYER_WALK_SPEED } from '../src/world/constants.ts';
import { findPath, MONSTER_SLOTS, navFor, pathLength, PLAYER_HOME, ZONE_RESOURCES, type SceneZone } from '../src/world/navigation.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function hero(pickaxe?: string, mining = 1): Player {
  const p = newPlayer('Hero', 0);
  for (const s of ['attack', 'strength', 'defence', 'hitpoints'] as const) p.xp[s] = xpForLevel(99);
  p.xp.mining = xpForLevel(mining);
  p.hp = 99;
  p.equipment = { weapon: 'rune_weapon' };
  p.inventory = pickaxe ? addItem(emptyInventory(), pickaxe, 1).inv : emptyInventory();
  return p;
}

let root: Root | null = null;
let game: GameApi;

function mount(initial: Player) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.spyOn(Math, 'random').mockReturnValue(0); // every swing succeeds, every monster misses
  const container = document.createElement('div');
  root = createRoot(container);
  function Harness() {
    game = useGameState(initial, () => undefined);
    return null;
  }
  act(() => root!.render(createElement(Harness)));
}

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('tap a world resource', () => {
  it('needs a pickaxe for ore rocks', () => {
    mount(hero());
    act(() => game.tapResource('res:farm:copper_rock'));
    expect(game.activity.type).toBe('idle');
    expect(game.toasts.at(-1)?.text).toMatch(/pickaxe/i);
    // level-aware: a Lv 1 miner is pointed at the Bronze Pickaxe, never Iron
    expect(game.toasts.at(-1)?.text).toContain('Bronze Pickaxe (120 GP)');
    expect(game.toasts.at(-1)?.text).not.toMatch(/Buy an? Iron/);
  });

  it('checks the level requirement before walking', () => {
    mount(hero('bronze_pickaxe', 1));
    act(() => game.tapResource('res:farm:iron_rock'));
    expect(game.activity.type).toBe('idle');
    expect(game.toasts.at(-1)?.text).toMatch(/Mining level 15/);
  });

  it('ignores nodes from other zones and unknown keys', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.tapResource('res:woods:coal_rock'));
    act(() => game.tapResource('res:farm:nope'));
    expect(game.activity.type).toBe('idle');
  });

  it('stops combat, waits for the walk-up, then mines with the pickaxe speed', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.target(game.spawns[0].key));
    expect(game.activity.type).toBe('combat');
    act(() => game.tapResource('res:farm:copper_rock'));
    expect(game.targetKey).toBeNull();
    expect(game.activity).toEqual({ type: 'gather', nodeId: 'copper_rock', spot: 'res:farm:copper_rock' });
    // still walking: no swings yet
    advance(3000);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
    act(() => game.arrive('res:farm:copper_rock'));
    const interval = Math.round(TICK_MS / 1.15);
    advance(interval + 120);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(1);
    advance(interval);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(2);
    expect(game.player.xp.mining).toBeGreaterThan(xpForLevel(1));
    // floating XP drop, loot text and a node pulse were emitted
    const kinds = game.fx.map((f) => f.kind);
    expect(kinds).toContain('xp');
    expect(kinds).toContain('loot');
    expect(game.fx.some((f) => f.kind === 'node' && f.anchor === 'res:farm:copper_rock')).toBe(true);
  });

  it('cancels a stalled resource walk without gathering', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    advance(APPROACH_TIMEOUT_MS - 500);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
    advance(60_000);
    expect(game.activity.type).toBe('idle');
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
  });

  it('waits through a long border crossing and gathers in the background after arrival', () => {
    mount(hero('bronze_pickaxe', 50));
    const key = 'res:woods:iron_rock';
    act(() => game.setSceneActive(true));
    act(() => game.tapResource(key));
    advance(21_000);
    act(() => game.regionChange('woods'));
    advance(4000);
    expect(countItem(game.player.inventory, 'iron_ore')).toBe(0);
    act(() => game.arrive(key));
    act(() => game.setSceneActive(false));
    advance(TICK_MS);
    expect(countItem(game.player.inventory, 'iron_ore')).toBe(1);
  });

  it('works for trees and fishing spots too', () => {
    mount(hero());
    act(() => game.tapResource('res:farm:tree'));
    act(() => game.arrive('res:farm:tree'));
    advance(TICK_MS + 150);
    expect(countItem(game.player.inventory, 'logs')).toBe(1);
    act(() => game.tapResource('res:farm:shrimp_spot'));
    expect(game.activity).toMatchObject({ type: 'gather', nodeId: 'shrimp_spot' });
    act(() => game.arrive('res:farm:shrimp_spot'));
    advance(TICK_MS + 150);
    expect(countItem(game.player.inventory, 'raw_shrimp')).toBe(1);
  });
});

describe('tap-to-walk & transitions', () => {
  it('walking on the ground stops skilling cleanly (no further ticks)', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.startGather('copper_rock'));
    advance(TICK_MS);
    const ore = countItem(game.player.inventory, 'copper_ore');
    act(() => game.walkTo());
    expect(game.activity.type).toBe('idle');
    advance(TICK_MS * 4);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(ore);
  });

  it('walking away from a fight ends combat', () => {
    mount(hero());
    act(() => game.target(game.spawns[0].key));
    act(() => game.walkTo());
    expect(game.activity.type).toBe('idle');
    expect(game.targetKey).toBeNull();
  });

  it('tapping a monster while skilling switches to combat (and waits for the walk-up)', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    vi.spyOn(Math, 'random').mockReturnValue(0.6); // hits land for real damage
    act(() => game.startGather('copper_rock'));
    const key = game.spawns[2].key;
    const hpBefore = game.spawns[2].hp;
    act(() => game.target(key, { walk: true }));
    expect(game.activity.type).toBe('combat');
    advance(3000);
    expect(game.spawns.find((s) => s.key === key)!.hp).toBe(hpBefore);
    act(() => game.arrive(key));
    advance(600);
    expect(game.spawns.find((s) => s.key === key)!.hp).toBeLessThan(hpBefore);
  });

  it('Skills-tab gathering pins the matching world node but does not wait for walking', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.startGather('copper_rock'));
    expect(game.activity).toEqual({ type: 'gather', nodeId: 'copper_rock', spot: 'res:farm:copper_rock' });
    advance(Math.round(TICK_MS / 1.15) + 120);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(1);
    // A node that does not exist in this zone just has no spot
    act(() => game.startGather('runite_rock'));
    expect(game.activity).toEqual({ type: 'gather', nodeId: 'runite_rock', spot: undefined });
  });

  it('changing zone drops a world-pinned activity', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.tapResource('res:farm:copper_rock'));
    act(() => game.setZone('woods'));
    expect(game.activity.type).toBe('idle');
  });
});

describe('approach waits for real arrival only while the 3D scene is live (regression: 6 s timeout)', () => {
  const oreInterval = Math.round(TICK_MS / 1.15);

  it('a slow cross-river walk (8.5 s) never starts mining before arrival', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    advance(8500); // the old 6 s timeout started swinging from across the river here
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
    expect(game.progress).toBe(0);
    act(() => game.arrive('res:farm:copper_rock'));
    advance(oreInterval + 120);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(1);
  });

  it('a slow walk to a monster never starts the fight before arrival', () => {
    mount(hero());
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    act(() => game.setSceneActive(true));
    const key = game.spawns[2].key;
    const hp = game.spawns[2].hp;
    act(() => game.target(key, { walk: true }));
    advance(8500);
    expect(game.spawns.find((s) => s.key === key)!.hp).toBe(hp);
    act(() => game.arrive(key));
    advance(600);
    expect(game.spawns.find((s) => s.key === key)!.hp).toBeLessThan(hp);
  });

  it('in 2D (no 3D scene mounted) world taps act immediately', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.tapResource('res:farm:copper_rock'));
    advance(oreInterval + 120);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(1);
  });

  it('if the 3D scene unmounts / hides mid-walk, the action starts right away', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    advance(2000);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(0);
    act(() => game.setSceneActive(false));
    advance(oreInterval + 220);
    expect(countItem(game.player.inventory, 'copper_ore')).toBe(1);
  });

  it('every walk-up in every zone finishes well inside the safety cap at the player walk speed', () => {
    expect(PLAYER_WALK_SPEED).toBeGreaterThanOrEqual(5.2);
    let worst = 0;
    for (const zone of ['farm', 'woods', 'crypt', 'peak'] as SceneZone[]) {
      const nav = navFor(zone);
      const starts = [PLAYER_HOME, ...MONSTER_SLOTS.map(([x, z]) => ({ x, z })), { x: -13, z: 11 }, { x: 13, z: 11 }];
      for (const from of starts) {
        for (const r of ZONE_RESOURCES[zone]) worst = Math.max(worst, pathLength(from, findPath(nav, from, r.stand)) / PLAYER_WALK_SPEED);
      }
    }
    expect(worst * 1000).toBeLessThan(APPROACH_TIMEOUT_MS / 1.5);
  });
});

describe('stale approach timers (regression: resource walk -> cooking / menu gathering)', () => {
  it('cooking right after tapping a far resource starts without waiting for the old walk', () => {
    const p = hero('bronze_pickaxe');
    p.inventory = addItem(p.inventory, 'raw_shrimp', 3).inv;
    mount(p);
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    act(() => game.startCook('raw_shrimp'));
    expect(game.activity).toEqual({ type: 'cook', rawId: 'raw_shrimp' });
    advance(TICK_MS + 150);
    expect(countItem(game.player.inventory, 'raw_shrimp')).toBe(2);
  });

  it('menu gathering after a world tap does not inherit the pending walk-up', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    act(() => game.startGather('tree')); // Skills tab: no walking requested
    advance(TICK_MS + 150);
    expect(countItem(game.player.inventory, 'logs')).toBe(1);
  });

  it('a late arrive() for the abandoned spot does not reset the new activity timer', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.tapResource('res:farm:copper_rock'));
    act(() => game.startGather('tree'));
    advance(TICK_MS - 300);
    act(() => game.arrive('res:farm:copper_rock'));
    advance(450);
    expect(countItem(game.player.inventory, 'logs')).toBe(1);
  });

  it('a new world tap still waits for its own walk-up', () => {
    mount(hero('bronze_pickaxe'));
    act(() => game.setSceneActive(true));
    act(() => game.startCook('raw_shrimp'));
    act(() => game.tapResource('res:farm:tree'));
    advance(TICK_MS * 3);
    expect(countItem(game.player.inventory, 'logs')).toBe(0);
    act(() => game.arrive('res:farm:tree'));
    advance(TICK_MS + 150);
    expect(countItem(game.player.inventory, 'logs')).toBe(1);
  });
});

describe('helpers', () => {
  it('maps gathering skills to 3D animations', () => {
    expect(gatherAction('copper_rock')).toBe('mine');
    expect(gatherAction('oak')).toBe('chop');
    expect(gatherAction('lobster_spot')).toBe('fish');
  });

  it('tints the 3D pickaxe with the best owned pickaxe', () => {
    expect(gearTints(hero()).pickaxe).toBeUndefined();
    expect(gearTints(hero('iron_pickaxe', 10)).pickaxe).toBe('iron');
    expect(gearTints(hero('iron_pickaxe', 5)).pickaxe).toBeUndefined();
  });
});

describe('connected world and magic', () => {
  function mage() {
    const p = hero();
    p.xp.magic = xpForLevel(50);
    p.mana = 50;
    return p;
  }

  it('stops activities, closes NPCs and tracks gate and quick visits', () => {
    mount(hero());
    act(() => {
      game.openNpc('rowan');
      game.startCook('raw_shrimp');
    });
    expect(game.activeNpcId).toBe('rowan');
    act(() => game.travelThroughGate('gate_farm_east'));
    expect(game.activeNpcId).toBeNull();
    expect(game.activity.type).toBe('idle');
    expect(game.zone).toBe('woods');
    expect(game.spawnGateId).toBe('gate_woods_west');
    act(() => {
      game.acceptQuest('echoes_crypt');
      game.target(game.spawns[0].key);
      game.travelThroughGate('gate_woods_north');
    });
    expect(game.targetKey).toBeNull();
    expect(game.spawnGateId).toBe('gate_crypt_south');
    expect(game.player.quests.echoes_crypt?.counts).toEqual([1, 0]);
    act(() => game.setZone('peak'));
    expect(game.spawnGateId).toBeNull();
    act(() => game.openNpc('kael'));
    expect(game.activeNpcId).toBe('kael');
  });

  it('chills one retaliation, enforces shared cooldown and regenerates mana', () => {
    const p = mage();
    mount(p);
    act(() => game.castCombatSpell('fireball'));
    expect(game.toasts.at(-1)?.text).toMatch(/Target a monster/);
    act(() => game.setZone('crypt'));
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    act(() => {
      game.acceptQuest('trial_elements');
      game.target(game.spawns[0].key);
      game.castCombatSpell('frost_blast');
      game.castCombatSpell('fireball');
    });
    expect(game.spellVfx).toMatchObject({ spellId: 'frost_blast', hit: true, damage: 10, monsterId: 'skeleton' });
    expect(game.player.mana).toBe(40);
    expect(game.player.xp.magic).toBeGreaterThan(p.xp.magic);
    expect(game.player.quests.trial_elements?.counts).toEqual([0, 1, 0]);
    const swings = () => game.fx.filter(f => f.kind === 'swing' && f.anchor === game.targetKey);
    advance(700);
    expect(swings()).toHaveLength(0);
    expect(game.player.mana).toBe(41);
    advance(TICK_MS);
    expect(swings()).toHaveLength(1);
    act(() => game.flee());
    advance(2500);
    expect(game.player.mana).toBe(45);
  });

  it('a rejected auto-target cast never cancels gathering or starts a fight (regression)', () => {
    const gathering = () => {
      act(() => game.startGather('copper_rock'));
      expect(game.activity).toMatchObject({ type: 'gather', nodeId: 'copper_rock' });
    };
    const expectUntouched = (toast: RegExp) => {
      expect(game.toasts.at(-1)?.text).toMatch(toast);
      expect(game.activity).toMatchObject({ type: 'gather', nodeId: 'copper_rock' });
      expect(game.targetKey).toBeNull();
    };
    // Locked level: Magic 1 cannot cast Fireball.
    const low = hero('bronze_pickaxe');
    low.mana = 50;
    mount(low);
    gathering();
    act(() => game.castCombatSpell('fireball', { autoTarget: true }));
    expectUntouched(/higher Magic level/);
    // Not enough mana.
    act(() => game.setPlayer({ ...game.player, xp: { ...game.player.xp, magic: xpForLevel(50) }, mana: 2 }));
    gathering();
    act(() => game.castCombatSpell('fireball', { autoTarget: true }));
    expectUntouched(/more mana/);
    // Cooldown: a successful cast, then flee back to gathering and cast again immediately.
    act(() => game.setPlayer({ ...game.player, mana: 50 }));
    act(() => game.castCombatSpell('arcane_bolt', { autoTarget: true }));
    expect(game.activity.type).toBe('combat');
    act(() => game.flee());
    gathering();
    act(() => game.castCombatSpell('arcane_bolt', { autoTarget: true }));
    expectUntouched(/cooling down/);
    expect(game.player.mana).toBe(46);
  });

  it('preserves damage on a live monster when leaving and returning', () => {
    mount(mage());
    act(() => game.setZone('crypt'));
    const full = game.spawns[0];
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    act(() => {
      game.target(full.key);
      game.castCombatSpell('frost_blast');
    });
    expect(game.spawns[0].hp).toBe(full.hp - 10);
    expect(game.spawns[0].dead).toBe(false);
    act(() => game.fastTravel('farm'));
    advance(10_000);
    act(() => game.setZone('crypt'));
    expect(game.spawns[0].hp).toBe(full.hp - 10);
  });

  it('keeps absolute respawn deadlines across borders and teleports', () => {
    mount(mage());
    act(() => game.setZone('crypt'));
    const full = game.spawns[0];
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.99);
    act(() => {
      game.target(full.key);
      game.castCombatSpell('arcane_nova');
    });
    const killed = game.spawns[0];
    expect(killed.dead).toBe(true);
    act(() => game.regionChange('woods'));
    advance(3000);
    act(() => game.fastTravel('crypt'));
    expect(game.spawns[0]).toEqual(killed);
    act(() => game.fastTravel('woods'));
    advance(1000);
    act(() => game.regionChange('crypt'));
    expect(game.spawns[0]).toEqual(full);
  });

  it('counts spell and melee kills once each across auto-fight respawns', () => {
    mount(mage());
    act(() => {
      game.acceptQuest('echoes_crypt');
      game.setZone('crypt');
    });
    const key = game.spawns[0].key;
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.99);
    act(() => {
      game.target(key);
      game.castCombatSpell('arcane_nova');
    });
    expect(game.spawns[0].dead).toBe(true);
    expect(game.player.quests.echoes_crypt?.counts).toEqual([1, 1]);
    advance(4000);
    expect(game.spawns[0].dead).toBe(false);
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.99);
    advance(700);
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.99);
    advance(TICK_MS);
    expect(game.player.quests.echoes_crypt?.counts).toEqual([1, 2]);
  });

  it('tracks mining and cooking and celebrates newly ready quests and rewards', () => {
    const p = hero('bronze_pickaxe');
    p.inventory = addItem(p.inventory, 'raw_shrimp', 2).inv;
    mount(p);
    act(() => {
      game.acceptQuest('borins_forge');
      game.startGather('copper_rock');
    });
    advance(5000);
    expect(game.player.quests.borins_forge?.counts).toEqual([3]);
    // Math.random is mocked to 0, so every ore also rolls a bonus gem (v4) — its toast follows the quest one.
    expect(game.toasts.some((t) => /ready to turn in/.test(t.text))).toBe(true);
    expect(game.toasts.at(-1)?.text).toMatch(/You found an Uncut Sapphire/);
    expect(countItem(game.player.inventory, 'uncut_sapphire')).toBe(3);
    vi.mocked(Math.random).mockReturnValue(0.99);
    act(() => {
      game.acceptQuest('oakvale_stew');
      game.startCook('raw_shrimp');
    });
    advance(2 * TICK_MS);
    expect(game.player.quests.oakvale_stew?.counts).toEqual([2]);
    act(() => game.turnInQuest('oakvale_stew'));
    expect(game.player.quests.oakvale_stew?.completed).toBe(true);
    expect(game.levelUp?.skill).toBe('cooking');
  });
});
