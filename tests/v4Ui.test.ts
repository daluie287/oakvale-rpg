// @vitest-environment jsdom
/**
 * v4 Phase 2 mobile UI: Smithing sub-tab (smelt & forge), Master Thorne's Slayer sheet & reward shop,
 * Slayer tracker / journal, combat-triangle badges + Auto-Loot toggle, Accessory slot & Bows shop,
 * 2D furnace / anvil / ground-loot / arrow fallback, the corner minimap and the retro Web Audio SFX.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import NpcDialogueSheet from '../src/components/NpcDialogueSheet.tsx';
import QuestsModal from '../src/components/QuestsModal.tsx';
import Hud from '../src/components/Hud.tsx';
import CombatTab from '../src/components/tabs/CombatTab.tsx';
import GearShopTab from '../src/components/tabs/GearShopTab.tsx';
import SkillsTab from '../src/components/tabs/SkillsTab.tsx';
import Viewport2D from '../src/components/Viewport2D.tsx';
import Minimap, { drawMinimap, MINIMAP_SIZE } from '../src/components/Minimap.tsx';
import { gearTints, useGameState, type GameApi } from '../src/game/useGameState.ts';
import { emptyInventory, countItem } from '../src/engine/inventory.ts';
import { newPlayer, type Player } from '../src/engine/player.ts';
import { xpForLevel } from '../src/engine/xp.ts';
import { makeFx } from '../src/world/fx.ts';
import { PLAYER_KEY } from '../src/world/constants.ts';
import type { ViewportProps } from '../src/components/viewportTypes.ts';
import * as sound from '../src/lib/sound.ts';
import { soundsForFx } from '../src/lib/useGameSounds.ts';
import type { Session } from '../src/lib/storage.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sound.resetAudioForTests();
});

function render(el: ReturnType<typeof createElement>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}

const btn = (text: string | RegExp, scope: ParentNode = document) =>
  [...scope.querySelectorAll('button')].find((b) =>
    typeof text === 'string' ? b.textContent?.trim() === text || b.getAttribute('aria-label') === text : text.test(b.textContent ?? '') || text.test(b.getAttribute('aria-label') ?? ''),
  ) ?? null;
const click = (el: Element | null) => {
  expect(el).not.toBeNull();
  act(() => (el as HTMLElement).click());
};

function player(f: (p: Player) => void = () => undefined): Player {
  const p = { ...newPlayer('Tester', 0), inventory: emptyInventory(), equipment: {} };
  f(p);
  return p;
}

const session: Session = { mode: 'local', username: 'Tester', guest: true };

function withItems(p: Player, items: [string, number][]) {
  let i = 0;
  for (const [id, n] of items) for (let k = 0; k < n; k++) p.inventory[i++] = { id, qty: 1 };
}

// ------------------------------------------------------------------ Smithing

describe('Skills ▸ Smithing sub-tab', () => {
  let game: GameApi;
  function mount(initial: Player, section?: 'smelt' | 'forge') {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    function Harness() {
      game = useGameState(initial, () => undefined);
      return createElement(SkillsTab, { game, session, initialView: section ? { panel: 'smithing', section, nonce: 1 } : undefined });
    }
    render(createElement(Harness));
  }

  it('Smelt Ores → Bars lists every bar with owned ore counts, Lv req & XP; Smelt starts smelting', () => {
    mount(player((p) => withItems(p, [['copper_ore', 3]])), 'smelt');
    const section = document.querySelector<HTMLElement>('[data-testid="smelt-section"]')!;
    expect(section).not.toBeNull();
    const bronze = section.querySelector<HTMLElement>('[data-testid="smelt-bronze_bar"]')!;
    expect(bronze.textContent).toContain('Bronze Bar');
    expect(bronze.textContent).toMatch(/1× Copper \(3\)/);
    expect(bronze.textContent).toMatch(/Lv 1 · 18 xp/);
    const rune = section.querySelector<HTMLElement>('[data-testid="smelt-rune_bar"]')!;
    expect(btn('Smelt', rune)!.disabled).toBe(true); // no runite, level too low
    const smelt = btn('Smelt', bronze)!;
    expect(smelt.className).toMatch(/min-h-\[44px\]/);
    click(smelt);
    expect(game.activity).toEqual({ type: 'smith', mode: 'smelt', recipeId: 'bronze_bar' });
    act(() => void vi.advanceTimersByTime(1900));
    expect(countItem(game.player.inventory, 'bronze_bar')).toBe(1);
    click(btn('Stop', document.querySelector('[data-testid="smelt-bronze_bar"]')!));
    expect(game.activity.type).toBe('idle');
  });

  it('Forge Bars → Gear has a Bronze → Rune tier filter with bar cost, Lv req, stat preview and Forge', () => {
    mount(
      player((p) => {
        p.xp.smithing = xpForLevel(5);
        withItems(p, [['bronze_bar', 2]]);
      }),
      'forge',
    );
    const forge = document.querySelector<HTMLElement>('[data-testid="forge-section"]')!;
    expect(forge).not.toBeNull();
    const tiers = [...forge.querySelectorAll('[aria-pressed]')].map((b) => b.textContent);
    expect(tiers).toEqual(['Bronze', 'Iron', 'Steel', 'Mithril', 'Adamant', 'Rune']);
    // defaults to the best tier the player can work (Smithing 5 → Iron)
    expect(btn('Iron', forge)!.getAttribute('aria-pressed')).toBe('true');
    click(btn('Bronze', forge));
    const weapon = forge.querySelector<HTMLElement>('[data-testid="forge-bronze_weapon"]')!;
    expect(weapon.textContent).toMatch(/1× Bronze Bar \(2\)/);
    expect(weapon.textContent).toMatch(/\+\d+ Att/);
    const pick = forge.querySelector<HTMLElement>('[data-testid="forge-bronze_pickaxe"]')!;
    expect(pick.textContent).toMatch(/x mining speed/);
    click(btn('Forge', weapon));
    expect(game.activity).toMatchObject({ type: 'smith', mode: 'forge', recipeId: 'bronze_weapon' });
    click(btn('Rune', forge));
    const rune = document.querySelector<HTMLElement>('[data-testid="forge-rune_body"]')!;
    expect(rune.textContent).toMatch(/3× Runite Bar|3× Rune Bar/);
    expect(btn('Forge', rune)!.disabled).toBe(true);
  });

  it('the Smithing panel button sits with the other skill panels', () => {
    mount(player());
    expect(btn('Smithing')).not.toBeNull();
    click(btn('Smithing'));
    expect(document.querySelector('[data-testid="smelt-section"]')).not.toBeNull();
  });
});

// ------------------------------------------------------------------ Slayer

describe('Master Thorne: Slayer task & reward shop', () => {
  const sheet = (p: Player, extra: Record<string, unknown> = {}) =>
    render(createElement(NpcDialogueSheet, { npcId: 'master_thorne', player: p, onClose: vi.fn(), onAccept: vi.fn(), onTurnIn: vi.fn(), ...extra }));

  it('shows points & streak and a Get New Slayer Task button when idle', () => {
    const onSlayerTask = vi.fn();
    sheet(player((p) => (p.slayer = { ...p.slayer, points: 12, streak: 3 })), { onSlayerTask, onBuySlayer: vi.fn() });
    const s = document.querySelector<HTMLElement>('[data-testid="slayer-section"]')!;
    expect(s.querySelector('[data-testid="slayer-points"]')?.textContent).toBe('12');
    expect(s.querySelector('[data-testid="slayer-streak"]')?.textContent).toBe('3');
    const get = btn('Get New Slayer Task', s)!;
    expect(get.className).toMatch(/min-h-\[44px\]/);
    click(get);
    expect(onSlayerTask).toHaveBeenCalledTimes(1);
  });

  it('shows the active task progress instead of the new-task button', () => {
    sheet(
      player((p) => (p.slayer = { ...p.slayer, active: { monsterId: 'lesser_demon', target: 8, killed: 3, rewardGp: 100, rewardXp: 900, rewardPoints: 10 } })),
      { onSlayerTask: vi.fn(), onBuySlayer: vi.fn() },
    );
    const task = document.querySelector<HTMLElement>('[data-testid="slayer-task"]')!;
    expect(task.textContent).toContain('Slay 8 Lesser Demons');
    expect(task.textContent).toContain('3 / 8');
    expect(btn('Get New Slayer Task')).toBeNull();
  });

  it('reward shop: Slayer Helm 35, XP Lamp 20, Rare Drop Charm 40 with 44px buy buttons; owned charm shows a tick', () => {
    const onBuySlayer = vi.fn();
    sheet(player((p) => (p.slayer = { ...p.slayer, points: 36 })), { onSlayerTask: vi.fn(), onBuySlayer });
    const shop = document.querySelector<HTMLElement>('[data-testid="slayer-shop"]')!;
    const helm = btn(/Buy Slayer Helm for 35/, shop)!;
    const lamp = btn(/Buy Antique XP Lamp for 20/, shop)!;
    const charm = btn(/Buy Rare Drop Charm for 40/, shop)!;
    for (const b of [helm, lamp, charm]) expect(b.className).toMatch(/min-h-\[44px\]/);
    expect(charm.disabled).toBe(true); // 36 < 40
    click(helm);
    expect(onBuySlayer).toHaveBeenCalledWith('slayer_helm');
    act(() => root!.unmount());
    root = null;
    sheet(player((p) => (p.slayer = { ...p.slayer, points: 50, unlockedCharm: true })), { onSlayerTask: vi.fn(), onBuySlayer });
    expect(document.querySelector('[data-testid="slayer-reward-rare_drop_charm"] [data-testid="owned-badge"]')?.textContent).toContain('Owned ✓');
    expect(btn(/Buy Rare Drop Charm/)).toBeNull();
  });

  it('World tab: talking to Thorne and taking a task shows the Slayer tracker; buying spends points', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let game!: GameApi;
    const initial = player((p) => {
      for (const s of ['attack', 'strength', 'defence', 'hitpoints'] as const) p.xp[s] = xpForLevel(30);
      p.hp = 30;
      p.slayer = { ...p.slayer, points: 25 };
    });
    function Harness() {
      game = useGameState(initial, () => undefined);
      return createElement(CombatTab, { game, use3D: false, onWebGLFail: vi.fn() });
    }
    render(createElement(Harness));
    expect(document.querySelector('[data-testid="slayer-tracker"]')).toBeNull();
    click(document.querySelector('[aria-label="Talk to Master Thorne"]'));
    click(btn('Get New Slayer Task'));
    expect(game.player.slayer.active).not.toBeNull();
    const tracker = document.querySelector<HTMLElement>('[data-testid="slayer-tracker"]')!;
    expect(tracker.textContent).toMatch(/Slay \d+ .+0 \/ \d+/);
    click(btn(/Buy Antique XP Lamp/));
    expect(game.player.slayer.points).toBe(5);
    click(tracker);
    expect(document.body.textContent).toContain('Quest & Slayer Journal');
    expect(document.querySelector('[data-testid="slayer-summary"]')).not.toBeNull();
  });

  it('the journal lists the Slayer summary above the quests', () => {
    render(createElement(QuestsModal, { player: player((p) => (p.slayer = { ...p.slayer, points: 7, completed: 2 })), onClose: vi.fn() }));
    expect(document.querySelector('[data-testid="slayer-points"]')?.textContent).toBe('7');
    expect(document.body.textContent).toContain('No active task');
  });
});

// ------------------------------------------------------------------ Combat tab

describe('World tab: combat triangle badges & Auto-Loot', () => {
  it('each monster shows its style & weakness, the target shows Advantage / Disadvantage, Auto-Loot toggles', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    let game!: GameApi;
    const initial = player((p) => {
      p.xp.ranged = xpForLevel(10);
      p.equipment = { weapon: 'shortbow' };
    });
    function Harness() {
      game = useGameState(initial, () => undefined);
      return createElement(CombatTab, { game, use3D: false, onWebGLFail: vi.fn() });
    }
    render(createElement(Harness));
    const badges = [...document.querySelectorAll('[data-testid="style-badge"]')];
    expect(badges.length).toBeGreaterThan(0);
    expect(badges[0].textContent).toContain('Melee · Weak: Magic');
    // a bow (Ranged) vs a Melee monster is at a disadvantage (Melee beats Ranged)
    expect(badges[0].querySelector('[aria-label]')?.getAttribute('aria-label')).toBe('Disadvantage');
    act(() => game.target(game.spawns[0].key));
    const ind = document.querySelector<HTMLElement>('[data-testid="triangle-indicator"]')!;
    expect(ind.textContent).toContain('Ranged: Disadvantage');
    expect(ind.textContent).toContain('Spells: Adv');
    const auto = btn(/Auto-Loot/)!;
    expect(auto.getAttribute('aria-pressed')).toBe('true'); // default ON
    click(auto);
    expect(game.autoLoot).toBe(false);
    expect(btn(/Auto-Loot/)!.getAttribute('aria-pressed')).toBe('false');
  });

  it('a wielded bow tints the 3D hero (Magic Bow gets its rune glow)', () => {
    expect(gearTints(player((p) => (p.equipment = { weapon: 'magic_bow' })))).toMatchObject({ bow: '#2b5f7a', bowGlow: '#6fe3ff' });
    expect(gearTints(player((p) => (p.equipment = { weapon: 'oak_bow' }))).bowGlow).toBeUndefined();
    expect(gearTints(player((p) => (p.equipment = { weapon: 'rune_weapon' }))).bow).toBeUndefined();
  });
});

// ------------------------------------------------------------------ Gear & Shop

describe('Gear & Shop: Accessory slot & Bows', () => {
  it('shows the 6th Accessory slot and lists every bow under Bows', () => {
    const p = player((x) => (x.equipment = { accessory: 'amulet_of_power' }));
    function Harness() {
      const [pl, setPl] = useState(p);
      return createElement(GearShopTab, { game: { player: pl, setPlayer: setPl, toast: vi.fn() } as unknown as GameApi });
    }
    render(createElement(Harness));
    expect(btn('Unequip Amulet of Power')).not.toBeNull();
    click(btn('Bows'));
    const rows = [...document.querySelectorAll('[data-testid="shop-ranged"]')];
    expect(rows.length).toBe(5);
    for (const name of ['Shortbow', 'Oak Bow', 'Willow Bow', 'Yew Bow', 'Magic Bow']) expect(document.body.textContent).toContain(name);
    act(() => root!.unmount());
    root = null;
    function Empty() {
      const [pl, setPl] = useState(player());
      return createElement(GearShopTab, { game: { player: pl, setPlayer: setPl, toast: vi.fn() } as unknown as GameApi });
    }
    render(createElement(Empty));
    expect(btn('Accessory slot empty')).not.toBeNull();
  });
});

// ------------------------------------------------------------------ 2D fallback

describe('2D fallback: furnace / anvil, ground loot, arrows & beams', () => {
  const base = (over: Partial<ViewportProps> = {}): ViewportProps => ({
    zone: 'farm', entities: [{ key: 'm1', kind: 'monster', monsterId: 'cow', name: 'Cow', hp: 8, maxHp: 8, level: 5 }],
    player: { name: 'Tester', hp: 10, maxHp: 10, gear: {} }, targetKey: null, onTarget: vi.fn(), fx: [],
    onResource: vi.fn(), onGround: vi.fn(), ...over,
  });

  it('station buttons open Smithing; loot cards pick up (rare ones glow)', () => {
    const onStation = vi.fn();
    const onLoot = vi.fn();
    render(createElement(Viewport2D, base({
      onStation, onLoot,
      groundLoot: [{ key: 'loot:1', x: 0, z: 0, rare: false, label: 'Bones' }, { key: 'loot:2', x: 1, z: 0, rare: true, label: 'Demon Blade' }],
    })));
    click(document.querySelector('[data-testid="station-2d-furnace"]'));
    click(document.querySelector('[data-testid="station-2d-anvil"]'));
    expect(onStation.mock.calls).toEqual([['furnace'], ['anvil']]);
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="loot-2d"]')];
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Pick up Bones', 'Pick up Demon Blade']);
    expect(cards[1].className).toContain('loot-card-rare');
    expect(cards[0].className).toMatch(/min-h-\[44px\]/);
    click(cards[1]);
    expect(onLoot).toHaveBeenCalledWith('loot:2');
  });

  it('an arrow fx streaks to the target card and a rare drop raises a 2D beam', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    let setFx!: (f: ReturnType<typeof makeFx>[]) => void;
    function Harness() {
      const [fx, set] = useState<ReturnType<typeof makeFx>[]>([]);
      setFx = set;
      return createElement(Viewport2D, base({ fx }));
    }
    render(createElement(Harness));
    const arrow = makeFx('arrow', PLAYER_KEY);
    const beam = makeFx('lootBeam', 'm1');
    act(() =>
      setFx([
        { ...arrow, arrowVfx: { id: arrow.id, from: PLAYER_KEY, targetKey: 'm1', damage: 3, hit: true, relation: 'advantage' } },
        { ...beam, lootBeam: { id: beam.id, anchor: 'm1', itemId: 'demon_blade', rare: true } },
      ]),
    );
    const el = document.querySelector<HTMLElement>('.arrow2d')!;
    expect(el).not.toBeNull();
    expect(el.dataset.arrow).toBe('hit');
    expect(el.className).toContain('arrow2d-hot');
    expect(document.querySelector('.beam2d')).not.toBeNull();
    act(() => void vi.advanceTimersByTime(4200));
    expect(document.querySelector('.arrow2d')).toBeNull();
    expect(document.querySelector('.beam2d')).toBeNull();
  });
});

// ------------------------------------------------------------------ Minimap

/** Records canvas calls (and supports every method the minimap uses). */
function recordingCtx() {
  const calls: string[] = [];
  const fills: string[] = [];
  const ctx: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1 };
  for (const k of ['clearRect', 'save', 'restore', 'beginPath', 'arc', 'clip', 'fillRect', 'translate', 'rotate', 'scale', 'moveTo', 'lineTo', 'closePath', 'stroke', 'setTransform']) {
    ctx[k] = (...args: unknown[]) => {
      calls.push(k);
      if (k === 'fillRect') fills.push(String(ctx.fillStyle));
      void args;
    };
  }
  ctx.fill = () => {
    calls.push('fill');
    fills.push(String(ctx.fillStyle));
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, fills };
}

describe('corner minimap', () => {
  it('draws terrain, river, bridge, NPCs, monsters, loot pings, gates and the facing arrow', () => {
    const { ctx, calls, fills } = recordingCtx();
    drawMinimap(ctx, 'farm', { yaw: 0.5, player: { x: 0, z: 2, facing: 1 }, monsters: [{ x: 1, z: -2 }], loot: [{ x: 2, z: 0, rare: true }] });
    expect(calls[0]).toBe('clearRect');
    expect(calls).toContain('clip');
    expect(calls).toContain('rotate');
    expect(fills).toContain('#3f7fc8'); // river
    expect(fills).toContain('#8a5a2e'); // bridge
    expect(fills).toContain('#f2c64a'); // NPC dots
    expect(fills).toContain('#e8402c'); // monster
    expect(fills).toContain('#c58cff'); // rare loot ping
    expect(fills).toContain('#5ff0f0'); // gate marker
    expect(fills).toContain('#ffffff'); // hero arrow
    // balanced save / restore (no leaked transforms between frames)
    expect(calls.filter((c) => c === 'save').length).toBe(calls.filter((c) => c === 'restore').length);
    const lava = recordingCtx();
    drawMinimap(lava.ctx, 'peak', { yaw: 0, player: null, monsters: [], loot: [] });
    expect(lava.fills).toContain('#e0561c');
  });

  it('renders a non-interactive canvas and no-ops without a 2D context; samples on an interval and stops on unmount', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const sample = vi.fn(() => ({ yaw: 0, player: { x: 0, z: 0, facing: 0 }, monsters: [], loot: [] }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    render(createElement(Minimap, { zone: 'farm', sample }));
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="minimap"]')!;
    expect(c.className).toContain('pointer-events-none');
    expect(c.style.width).toBe(`${MINIMAP_SIZE}px`);
    expect(sample).not.toHaveBeenCalled(); // no context → nothing to draw
    act(() => root!.unmount());
    root = null;
    const rec = recordingCtx();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(rec.ctx as never);
    render(createElement(Minimap, { zone: 'farm', sample }));
    expect(sample).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(800));
    expect(sample.mock.calls.length).toBeGreaterThanOrEqual(9); // ~12 Hz
    act(() => root!.unmount());
    root = null;
    const n = sample.mock.calls.length;
    act(() => void vi.advanceTimersByTime(800));
    expect(sample.mock.calls.length).toBe(n);
  });
});

// ------------------------------------------------------------------ Sound

class FakeParam {
  value = 0;
  setValueAtTime = vi.fn();
  exponentialRampToValueAtTime = vi.fn();
}
class FakeNode {
  connect = vi.fn();
  disconnect = vi.fn();
}
class FakeAudioContext {
  static oscillators = 0;
  static instances = 0;
  state: AudioContextState = 'running';
  currentTime = 0;
  sampleRate = 8000;
  destination = {};
  constructor() {
    FakeAudioContext.instances++;
  }
  createGain() {
    return Object.assign(new FakeNode(), { gain: new FakeParam() });
  }
  createOscillator() {
    FakeAudioContext.oscillators++;
    return Object.assign(new FakeNode(), { type: 'sine', frequency: new FakeParam(), start: vi.fn(), stop: vi.fn(), onended: null });
  }
  createBuffer(_c: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  createBufferSource() {
    return Object.assign(new FakeNode(), { buffer: null, start: vi.fn(), stop: vi.fn(), onended: null });
  }
  createBiquadFilter() {
    return Object.assign(new FakeNode(), { type: 'lowpass', frequency: new FakeParam(), Q: new FakeParam() });
  }
  resume = vi.fn(() => Promise.resolve());
  suspend = vi.fn(() => Promise.resolve());
  close = vi.fn(() => Promise.resolve());
}

const ALL_SOUNDS = () => [
  sound.playSwordHit(), sound.playBowTwang(), sound.playSkillingClink(), sound.playLootChime(false), sound.playLootChime(true), sound.playLevelUp(),
  ...(['arcane_bolt', 'fireball', 'frost_blast', 'lightning_bolt', 'arcane_nova'] as const).map((id) => sound.playSpell(id)),
];

describe('retro Web Audio SFX', () => {
  beforeEach(() => {
    FakeAudioContext.oscillators = 0;
    FakeAudioContext.instances = 0;
  });

  it('safely no-ops without Web Audio (jsdom / SSR)', () => {
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    expect(sound.soundSupported()).toBe(false);
    expect(sound.unlockAudio()).toBe(false);
    const off = sound.installAudioUnlock();
    expect(() => off()).not.toThrow();
    expect(ALL_SOUNDS().every((r) => r === false)).toBe(true);
  });

  it('unlocks on the first touch / pointer gesture (iOS), plays every sound, and respects mute', () => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    expect(sound.soundSupported()).toBe(true);
    const off = sound.installAudioUnlock(window);
    expect(sound.playSwordHit()).toBe(false); // locked until a gesture
    expect(FakeAudioContext.instances).toBe(0);
    window.dispatchEvent(new Event('touchend'));
    expect(sound.audioUnlocked()).toBe(true);
    window.dispatchEvent(new Event('pointerdown'));
    expect(FakeAudioContext.instances).toBe(1); // listeners removed after the unlock
    expect(ALL_SOUNDS().every((r) => r === true)).toBe(true);
    expect(FakeAudioContext.oscillators).toBeGreaterThan(20);
    sound.setSoundEnabled(false);
    const before = FakeAudioContext.oscillators;
    expect(ALL_SOUNDS().every((r) => r === false)).toBe(true);
    expect(FakeAudioContext.oscillators).toBe(before);
    sound.setSoundEnabled(true);
    expect(sound.playBowTwang()).toBe(true);
    off();
  });

  it('iOS: never plays on a suspended context; keeps the unlock armed until resume() really runs, and re-arms after an interruption', async () => {
    /** Starts suspended (iOS); `resume()` only takes effect when `allowResume` is set (a real gesture). */
    class SuspendedAudioContext extends FakeAudioContext {
      static allowResume = false;
      static last: SuspendedAudioContext | null = null;
      state: AudioContextState = 'suspended';
      private listeners: (() => void)[] = [];
      constructor() {
        super();
        SuspendedAudioContext.last = this;
      }
      addEventListener(type: string, fn: () => void) {
        if (type === 'statechange') this.listeners.push(fn);
      }
      setState(next: AudioContextState) {
        this.state = next;
        this.listeners.forEach((fn) => fn());
      }
      resume = vi.fn(() => {
        if (SuspendedAudioContext.allowResume) this.setState('running');
        return Promise.resolve();
      });
    }
    const flush = () => new Promise<void>((r) => setTimeout(r, 0));
    vi.stubGlobal('AudioContext', SuspendedAudioContext);
    const off = sound.installAudioUnlock(window);
    expect(sound.audioUnlockPending()).toBe(true);

    // First gesture: the context is created but iOS refuses to resume it.
    window.dispatchEvent(new Event('touchend'));
    await flush();
    const ac = SuspendedAudioContext.last!;
    expect(ac.state).toBe('suspended');
    const oscBefore = FakeAudioContext.oscillators;
    expect(ALL_SOUNDS().every((r) => r === false)).toBe(true); // nothing queued on a suspended context
    expect(FakeAudioContext.oscillators).toBe(oscBefore);
    expect(sound.audioUnlockPending()).toBe(true); // still listening

    // A later gesture succeeds: listeners come off only once the context is running.
    SuspendedAudioContext.allowResume = true;
    window.dispatchEvent(new Event('click'));
    await flush();
    expect(ac.state).toBe('running');
    expect(sound.audioUnlockPending()).toBe(false);
    expect(sound.playSwordHit()).toBe(true);
    expect(SuspendedAudioContext.instances).toBe(1);

    // iOS interrupts the context (phone call / lock screen): sounds stop and the unlock re-arms.
    SuspendedAudioContext.allowResume = false;
    ac.setState('interrupted' as AudioContextState);
    expect(sound.playSwordHit()).toBe(false);
    expect(sound.audioUnlockPending()).toBe(true);
    SuspendedAudioContext.allowResume = true;
    window.dispatchEvent(new Event('pointerdown'));
    await flush();
    expect(ac.state).toBe('running');
    expect(sound.audioUnlockPending()).toBe(false);
    expect(sound.playBowTwang()).toBe(true);
    expect(SuspendedAudioContext.instances).toBe(1); // same context, resumed cleanly

    // Muting suspends without re-arming; cleanup removes everything.
    sound.setSoundEnabled(false);
    ac.setState('suspended');
    expect(sound.audioUnlockPending()).toBe(false);
    off();
    expect(sound.audioUnlockPending()).toBe(false);
  });

  it('maps game fx to the right sounds', () => {
    const spy = {
      sword: vi.spyOn(sound, 'playSwordHit'),
      bow: vi.spyOn(sound, 'playBowTwang'),
      spell: vi.spyOn(sound, 'playSpell'),
      clink: vi.spyOn(sound, 'playSkillingClink'),
      chime: vi.spyOn(sound, 'playLootChime'),
    };
    soundsForFx([makeFx('swing', PLAYER_KEY)]);
    expect(spy.sword).toHaveBeenCalledTimes(1);
    soundsForFx([makeFx('arrow', PLAYER_KEY), makeFx('swing', PLAYER_KEY)]);
    expect(spy.bow).toHaveBeenCalledTimes(1);
    expect(spy.sword).toHaveBeenCalledTimes(1); // the twang voices the shot
    const f = makeFx('text', 'm1', 'Fire');
    soundsForFx([{ ...f, spellVfx: { id: f.id, spellId: 'fireball', monsterId: 'cow', targetKey: 'm1', damage: 1, hit: true } }, makeFx('swing', PLAYER_KEY)]);
    expect(spy.spell).toHaveBeenCalledWith('fireball');
    expect(spy.sword).toHaveBeenCalledTimes(1);
    soundsForFx([makeFx('node', 'res:farm:copper_rock')]);
    soundsForFx([makeFx('node', 'res:farm:shrimp_spot')]);
    soundsForFx([makeFx('xp', PLAYER_KEY, '+18 Smith')]);
    expect(spy.clink).toHaveBeenCalledTimes(2);
    const b = makeFx('lootBeam', 'm1');
    soundsForFx([{ ...b, lootBeam: { id: b.id, anchor: 'm1', itemId: 'demon_blade', rare: true } }]);
    expect(spy.chime).toHaveBeenCalledWith(true);
  });

  it('Hud has a compact 44px Sound On/Off toggle', () => {
    const onToggleSound = vi.fn();
    render(createElement(Hud, { player: player(), use3D: true, onToggle3D: vi.fn(), sync: 'local', serverMode: false, onSettings: vi.fn(), sound: true, onToggleSound }));
    const b = document.querySelector<HTMLButtonElement>('[data-testid="sound-toggle"]')!;
    expect(b.className).toMatch(/w-11 h-11/);
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(b.textContent).toContain('SFX');
    click(b);
    expect(onToggleSound).toHaveBeenCalledTimes(1);
  });
});
