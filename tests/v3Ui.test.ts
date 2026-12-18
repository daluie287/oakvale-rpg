// @vitest-environment jsdom
/**
 * v3 Phase 2B mobile UI: NPC dialogue sheet, one-tap spell bar, mana HUD, quest tracker & journal,
 * Staves shop category, and the 2D fallback's gate buttons / NPC cards / spell feedback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import NpcDialogueSheet from '../src/components/NpcDialogueSheet.tsx';
import SpellBar from '../src/components/SpellBar.tsx';
import QuestsModal from '../src/components/QuestsModal.tsx';
import Hud from '../src/components/Hud.tsx';
import CombatTab from '../src/components/tabs/CombatTab.tsx';
import GearShopTab from '../src/components/tabs/GearShopTab.tsx';
import { gearTints, useGameState, type GameApi } from '../src/game/useGameState.ts';
import { emptyInventory } from '../src/engine/inventory.ts';
import { maxMana, newPlayer, type Player } from '../src/engine/player.ts';
import { xpForLevel } from '../src/engine/xp.ts';
import { SPELLS } from '../src/engine/magic.ts';
import { QUESTS } from '../src/engine/quests.ts';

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

describe('NpcDialogueSheet', () => {
  it('renders fixed above the bottom tab bar (portalled, dialog, spacer) and accepts a quest', () => {
    const onAccept = vi.fn();
    const onClose = vi.fn();
    render(createElement(NpcDialogueSheet, { npcId: 'rowan', player: player(), onClose, onAccept, onTurnIn: vi.fn() }));
    const sheet = document.querySelector<HTMLElement>('[data-testid="npc-sheet"]')!;
    expect(sheet).not.toBeNull();
    expect(sheet.classList.contains('fixed')).toBe(true);
    expect(sheet.classList.contains('item-sheet')).toBe(true); // same --tabbar-h pinned class as ItemActionSheet
    expect(sheet.parentElement).toBe(document.body);
    expect(host!.contains(sheet)).toBe(false);
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(host!.querySelector('[data-testid="npc-sheet-spacer"]')).not.toBeNull();
    expect(sheet.textContent).toContain('Elder Rowan');
    expect(sheet.textContent).toContain('Village Elder');
    expect(sheet.querySelector('[data-testid="npc-line"]')?.textContent?.length).toBeGreaterThan(20);
    expect(sheet.textContent).toContain('Oakvale Stew');
    expect(sheet.textContent).toMatch(/250 gp/);
    expect(sheet.querySelector('[data-marker="available"]')?.textContent).toBe('!');
    // 44px close target
    expect(btn('Close', sheet)?.className).toMatch(/w-11 h-11/);
    click(btn('Accept Quest', sheet));
    expect(onAccept).toHaveBeenCalledWith('oakvale_stew');
    // Escape and outside taps close it
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => document.body.click());
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('shows progress and a Turn In Quest button when ready (bright gold ?)', () => {
    const onTurnIn = vi.fn();
    const p = player((x) => {
      x.quests = { oakvale_stew: { counts: [2], completed: false } };
    });
    render(createElement(NpcDialogueSheet, { npcId: 'rowan', player: p, onClose: vi.fn(), onAccept: vi.fn(), onTurnIn }));
    const sheet = document.querySelector<HTMLElement>('[data-testid="npc-sheet"]')!;
    expect(sheet.querySelector('[data-marker="ready"]')?.textContent).toBe('?');
    expect(sheet.textContent).toContain('2/2');
    expect(btn('Accept Quest', sheet)).toBeNull();
    click(btn('Turn In Quest', sheet));
    expect(onTurnIn).toHaveBeenCalledWith('oakvale_stew');
  });

  it('in-progress quests show a silver ? and Kael lists both of his quests', () => {
    const p = player((x) => {
      x.quests = { echoes_crypt: { counts: [1, 1], completed: false }, bane_demon: { counts: [0], completed: false } };
    });
    render(createElement(NpcDialogueSheet, { npcId: 'kael', player: p, onClose: vi.fn(), onAccept: vi.fn(), onTurnIn: vi.fn() }));
    const sheet = document.querySelector<HTMLElement>('[data-testid="npc-sheet"]')!;
    expect(sheet.querySelector('[data-marker="active"]')).not.toBeNull();
    expect(sheet.querySelector('[data-testid="npc-quest-echoes_crypt"]')?.textContent).toContain('1/3');
    expect(sheet.querySelector('[data-testid="npc-quest-bane_demon"]')?.textContent).toContain('Demon Slayer Trophy');
  });

  it('Borin opens the shop and Maren opens the bank', () => {
    const onOpenShop = vi.fn();
    render(createElement(NpcDialogueSheet, { npcId: 'borin', player: player(), onClose: vi.fn(), onAccept: vi.fn(), onTurnIn: vi.fn(), onOpenShop }));
    click(btn('Open Shop'));
    expect(onOpenShop).toHaveBeenCalledTimes(1);
    expect(btn('Open Bank')).toBeNull();
    act(() => root!.unmount());
    root = null;
    const onOpenBank = vi.fn();
    render(createElement(NpcDialogueSheet, { npcId: 'maren', player: player(), onClose: vi.fn(), onAccept: vi.fn(), onTurnIn: vi.fn(), onOpenBank }));
    click(btn('Open Bank'));
    expect(onOpenBank).toHaveBeenCalledTimes(1);
  });
});

describe('SpellBar', () => {
  it('renders all 5 spells with mana costs and 44px+ touch targets; locked spells show their level', () => {
    const onCast = vi.fn();
    const el = render(createElement(SpellBar, { player: player((p) => (p.mana = 20)), onCast, cooldownMs: 1400 }));
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('[data-spell]')];
    expect(buttons.map((b) => b.dataset.spell)).toEqual(SPELLS.map((s) => s.id));
    for (const b of buttons) expect(b.className).toContain('spell-btn'); // min-height 52px
    expect(buttons[0].disabled).toBe(false);
    expect(buttons.slice(1).every((b) => b.disabled)).toBe(true);
    expect([...el.querySelectorAll('[data-testid="spell-lock"]')].map((x) => x.textContent)).toEqual(['Lv 10', 'Lv 20', 'Lv 30', 'Lv 40']);
    expect(buttons[0].textContent).toContain('4 mp');
    click(buttons[0]);
    expect(onCast).toHaveBeenCalledWith('arcane_bolt');
    click(buttons[1]); // disabled: no cast
    expect(onCast).toHaveBeenCalledTimes(1);
  });

  it('disables spells the hero cannot afford, and shows a cooldown sweep after a cast', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const p = player((x) => {
      x.xp.magic = xpForLevel(50);
      x.mana = 9;
    });
    const el = render(createElement(SpellBar, { player: p, onCast: vi.fn(), cooldownUntil: performance.now() + 1400, cooldownMs: 1400 }));
    const state = [...el.querySelectorAll<HTMLButtonElement>('[data-spell]')].map((b) => b.disabled);
    expect(state).toEqual([false, false, true, true, true]); // 4 & 8 mana ok; 10, 14, 20 too expensive
    expect(el.querySelectorAll('.spell-cd')).toHaveLength(5);
  });

  it('mounts the cooldown overlay only while the cooldown runs (regression: replay on tab switch, stuck dark bar with reduced motion)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const p = player((x) => {
      x.xp.magic = xpForLevel(50);
      x.mana = 50;
    });
    const until = performance.now() + 1400;
    const el = render(createElement(SpellBar, { player: p, onCast: vi.fn(), cooldownUntil: until, cooldownMs: 1400 }));
    const overlays = () => el.querySelectorAll<HTMLElement>('.spell-cd');
    expect(overlays()).toHaveLength(5);
    expect(el.querySelectorAll('[data-cooling]')).toHaveLength(5);
    act(() => void vi.advanceTimersByTime(1399));
    expect(overlays()).toHaveLength(5);
    // Unmounted right when the cooldown expires — even if CSS animations never run (reduced motion).
    act(() => void vi.advanceTimersByTime(1));
    expect(overlays()).toHaveLength(0);
    expect(el.querySelectorAll('[data-cooling]')).toHaveLength(0);

    // Switching tabs away and back (remount) after expiry never replays the sweep.
    act(() => root!.unmount());
    host!.remove();
    const again = render(createElement(SpellBar, { player: p, onCast: vi.fn(), cooldownUntil: until, cooldownMs: 1400 }));
    expect(again.querySelectorAll('.spell-cd')).toHaveLength(0);

    // A remount mid-cooldown resumes the sweep where it was instead of restarting it.
    act(() => root!.unmount());
    host!.remove();
    const mid = render(createElement(SpellBar, { player: p, onCast: vi.fn(), cooldownUntil: performance.now() + 400, cooldownMs: 1400 }));
    const cd = mid.querySelector<HTMLElement>('.spell-cd')!;
    expect(cd.style.animationDelay).toBe('-1000ms');
    act(() => void vi.advanceTimersByTime(400));
    expect(mid.querySelectorAll('.spell-cd')).toHaveLength(0);
  });

  it('reduced motion gets a subtle static cooldown dim, not the dark sweep curtain', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n'));
    const rule = /\.spell-cd\s*\{([^}]*)\}/.exec(reduced)?.[1] ?? '';
    expect(rule).toMatch(/animation:\s*none/);
    expect(rule).toMatch(/transform:\s*none/);
    const alpha = Number(/rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/.exec(rule)?.[1]);
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(0.55);
    // Gate labels are 44px touch targets in both viewports.
    expect(/\.gate-label\s*\{[^}]*min-height:\s*44px/.test(css)).toBe(true);
  });
});

describe('Quest journal & tracker', () => {
  it('lists all 5 quests with Quest Points, NPC locations and rewards', () => {
    const p = player((x) => {
      x.quests = { oakvale_stew: { counts: [2], completed: true }, trial_elements: { counts: [1, 0, 1], completed: false } };
    });
    render(createElement(QuestsModal, { player: p, onClose: vi.fn() }));
    expect(document.querySelector('[data-testid="quest-points"]')?.textContent).toBe('1 / 9 QP');
    for (const q of QUESTS) expect(document.querySelector(`[data-testid="journal-${q.id}"]`)?.textContent).toContain(q.name);
    expect(document.querySelector('[data-testid="journal-trial_elements"]')?.textContent).toMatch(/Archmage Lyra · Goblin Woods/);
    expect(document.querySelector('[data-testid="journal-bane_demon"]')?.textContent).toContain('2,500 gp');
  });
});

describe('Mana HUD', () => {
  it('shows a compact blue mana bar alongside HP', () => {
    const p = player((x) => (x.mana = 7));
    render(createElement(Hud, { player: p, use3D: false, onToggle3D: vi.fn(), sync: 'local', serverMode: false, onSettings: vi.fn() }));
    const mana = document.querySelector('[data-testid="hud-mana"]')!;
    expect(mana.textContent).toBe(`7/${maxMana(p)} mp`);
  });
});

describe('Gear & Shop: Staves', () => {
  it('lists the 3 Magic Staves with Magic/Mana bonus lines and Magic level badges', () => {
    const p = player();
    function Harness() {
      const [pl, setPl] = useState(p);
      return createElement(GearShopTab, { game: { player: pl, setPlayer: setPl, toast: vi.fn() } as unknown as GameApi });
    }
    render(createElement(Harness));
    click(btn('Staves'));
    const rows = [...document.querySelectorAll('[data-testid="shop-magic"]')];
    expect(rows.map((r) => r.textContent)).toEqual(['Magic +6 · Mana +5', 'Magic +18 · Mana +15', 'Magic +34 · Mana +30']);
    expect([...document.querySelectorAll('[data-testid="req-badge"]')].map((b) => b.textContent)).toEqual(['Requires Magic Lv 20', 'Requires Magic Lv 35']);
    click(btn('Weapons'));
    expect(document.querySelectorAll('[data-testid="shop-magic"]')).toHaveLength(0);
    expect(document.body.textContent).toContain('Runite Sword');
  });

  it('a wielded staff tints the 3D hero with its orb glow', () => {
    expect(gearTints(player((p) => (p.equipment = { weapon: 'runic_staff' })))).toMatchObject({ weapon: 'rune', staff: '#62f4ff' });
    expect(gearTints(player((p) => (p.equipment = { weapon: 'rune_weapon' }))).staff).toBeUndefined();
  });
});

describe('World tab (2D fallback) integration', () => {
  let game: GameApi;
  function mount(initial: Player) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const onNavigate = vi.fn();
    function Harness() {
      game = useGameState(initial, () => undefined);
      return createElement(CombatTab, { game, use3D: false, onWebGLFail: vi.fn(), onNavigate });
    }
    render(createElement(Harness));
    return { onNavigate };
  }
  const mage = () =>
    player((p) => {
      for (const s of ['attack', 'strength', 'defence', 'hitpoints', 'magic'] as const) p.xp[s] = xpForLevel(50);
      p.hp = 50;
      p.mana = 60;
    });

  it('renders NPC cards with ! badges and gate buttons; talking opens the sheet, accepting updates the marker', () => {
    const { onNavigate } = mount(mage());
    const npcs = [...document.querySelectorAll('[data-testid="npc-2d"]')];
    expect(npcs.map((n) => n.getAttribute('aria-label'))).toEqual(['Talk to Elder Rowan', 'Talk to Blacksmith Borin', 'Talk to Banker Maren', 'Talk to Master Thorne']);
    expect(npcs.map((n) => n.querySelector('[data-marker]')?.getAttribute('data-marker') ?? null)).toEqual(['available', 'available', null, null]);
    expect([...document.querySelectorAll('[data-testid="gate-2d"]')].map((g) => g.textContent)).toEqual(['\u2192 Goblin Woods']);
    click(npcs[0]);
    expect(game.activeNpcId).toBe('rowan');
    const sheet = document.querySelector<HTMLElement>('[data-testid="npc-sheet"]')!;
    expect(sheet).not.toBeNull(); // the opening tap did not immediately close it
    click(btn('Accept Quest', sheet));
    expect(game.player.quests.oakvale_stew).toBeDefined();
    expect(document.querySelector('[aria-label="Talk to Elder Rowan"] [data-marker="active"]')).not.toBeNull();
    // Borin's shop shortcut switches tabs and closes the sheet
    click(document.querySelector('[aria-label="Talk to Blacksmith Borin"]'));
    click(btn('Open Shop'));
    expect(onNavigate).toHaveBeenCalledWith('gear');
    expect(game.activeNpcId).toBeNull();
  });

  it('gate buttons travel to the matching entrance; the quest tracker opens the journal', () => {
    mount(mage());
    expect(document.querySelector('[data-testid="quest-tracker"]')?.textContent).toContain('0/9 QP');
    click(document.querySelector('[data-testid="gate-2d"]'));
    expect(game.zone).toBe('woods');
    expect(game.spawnGateId).toBe('gate_woods_west');
    expect([...document.querySelectorAll('[data-testid="gate-2d"]')].map((g) => g.textContent)).toEqual(['\u2190 Oakvale Farm', '\u2191 Barrows Crypt']);
    click(document.querySelector('[aria-label="Talk to Archmage Lyra"]'));
    click(btn('Accept Quest'));
    expect(document.querySelector('[data-testid="quest-tracker"]')?.textContent).toContain('Trial of the Elements');
    click(document.querySelector('[data-testid="quest-tracker"]'));
    expect(document.querySelector('[data-testid="quest-points"]')?.textContent).toBe('0 / 9 QP');
  });

  it('tapping a spell while idle auto-targets a monster, casts immediately and shows 2D spell feedback', () => {
    mount(mage());
    const before = game.player;
    vi.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.9); // accuracy roll hits, damage roll high
    click(document.querySelector('[data-spell="fireball"]'));
    expect(game.targetKey).toBe(game.spawns[0].key);
    expect(game.activity.type).toBe('combat');
    expect(game.player.mana).toBe(before.mana - 8);
    expect(game.player.xp.magic).toBeGreaterThan(before.xp.magic);
    expect(game.player.xp.hitpoints).toBeGreaterThan(before.xp.hitpoints);
    expect(game.spellVfx?.spellId).toBe('fireball');
    expect(document.querySelector('.spell2d[data-spell="fireball"]')).not.toBeNull();
    expect(document.querySelector('.spell2d-burst')).not.toBeNull();
    // the shared cooldown blocks an immediate second cast
    click(document.querySelector('[data-spell="arcane_bolt"]'));
    expect(game.player.mana).toBe(before.mana - 8);
    expect(game.toasts.at(-1)?.text).toMatch(/cooling down/);
    expect(document.querySelectorAll('.spell-cd')).toHaveLength(5);
    act(() => void vi.advanceTimersByTime(1400));
    expect(document.querySelectorAll('.spell-cd')).toHaveLength(0);
  });

  it('the 2D viewport can grow / scroll instead of clipping NPCs, gates and resources on small phones', () => {
    mount(mage());
    const vp = document.querySelector<HTMLElement>('[data-testid="viewport-2d"]')!;
    expect(vp.parentElement!.classList.contains('world-viewport')).toBe(true);
    expect(vp.querySelector('.viewport-2d-scroll')!.className).toContain('overflow-y-auto');
    expect(vp.style.minHeight).toBe('inherit');
  });
});
