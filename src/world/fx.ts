import type { CombatRelation } from '../engine/combat.ts';
import type { SpellId } from '../engine/magic.ts';

export interface SpellVfx {
  id: number;
  spellId: SpellId;
  monsterId: string;
  targetKey: string;
  damage: number;
  hit: boolean;
}

/** A Ranged attack: an arrow flies from `from` (the hero) to `targetKey`. */
export interface ArrowVfx {
  id: number;
  from: string;
  targetKey: string;
  damage: number;
  hit: boolean;
  /** Combat-triangle relation of the shot (advantage → brighter trail). */
  relation?: CombatRelation;
}

/** A loot beam over a drop (rare drops get the tall coloured beam). */
export interface LootBeamVfx {
  id: number;
  /** World anchor: monster key, `loot:<n>` ground pile key or the player. */
  anchor: string;
  itemId: string;
  rare: boolean;
}

/** Floating combat text (hitsplats, XP drops, heals) as a lightweight DOM overlay. */
/** `loot` = small floating item text; `node` = a resource node reacts (tree shake / rock sparks / splash). */
/** `arrow` / `lootBeam` carry 3D payloads (`arrowVfx` / `lootBeam`); the DOM overlay ignores them. */
/** `teleport` = v5 fast travel / Home Teleport (SFX cue; the 3D ring comes from the teleport request). */
export type FxKind = 'hit' | 'miss' | 'heal' | 'xp' | 'text' | 'loot' | 'swing' | 'hurt' | 'death' | 'revive' | 'node' | 'arrow' | 'lootBeam' | 'teleport';

export interface FxEvent {
  id: number;
  kind: FxKind;
  anchor: string;
  text?: string;
  spellVfx?: SpellVfx;
  arrowVfx?: ArrowVfx;
  lootBeam?: LootBeamVfx;
}

let nextId = 1;
export function makeFx(kind: FxKind, anchor: string, text?: string): FxEvent {
  return { id: nextId++, kind, anchor, text };
}

export type Projector = (anchor: string, out: { x: number; y: number; visible: boolean }, heightFrac: number) => void;

interface Item {
  el: HTMLDivElement;
  anchor: string;
  kind: FxKind;
  born: number;
  life: number;
  dx: number;
  dy: number;
}

export class FxLayer {
  private items: Item[] = [];
  private root: HTMLElement;
  private tmp = { x: 0, y: 0, visible: false };

  constructor(root: HTMLElement) {
    this.root = root;
  }

  spawn(ev: FxEvent) {
    if (ev.kind !== 'hit' && ev.kind !== 'miss' && ev.kind !== 'heal' && ev.kind !== 'xp' && ev.kind !== 'text' && ev.kind !== 'loot') return;
    const el = document.createElement('div');
    el.className = 'fx';
    const now = performance.now();
    let life = 1100;
    let dx = 0;
    let dy = 0;
    if (ev.kind === 'xp') {
      el.innerHTML = `<div class="xpdrop">${escapeHtml(ev.text ?? '')}</div>`;
      life = 1500;
      const stacked = this.items.filter((i) => i.kind === 'xp' && i.anchor === ev.anchor && now - i.born < 400).length;
      dy = -stacked * 16;
      dx = 18;
    } else if (ev.kind === 'loot') {
      el.innerHTML = `<div class="lootdrop">${escapeHtml(ev.text ?? '')}</div>`;
      life = 1400;
      dx = -22;
      dy = 10;
    } else if (ev.kind === 'text') {
      el.innerHTML = `<div class="special-text">${escapeHtml(ev.text ?? '')}</div>`;
      life = 1600;
    } else {
      const cls = ev.kind === 'hit' ? 'splat-red' : ev.kind === 'miss' ? 'splat-blue' : 'splat-green';
      el.innerHTML = `<div class="splat ${cls}">${escapeHtml(ev.text ?? '0')}</div>`;
      const live = this.items.filter((i) => i.anchor === ev.anchor && (i.kind === 'hit' || i.kind === 'miss' || i.kind === 'heal')).length;
      const offsets = [[0, 0], [-16, 14], [16, 14], [0, 26]];
      [dx, dy] = offsets[live % offsets.length];
    }
    el.style.opacity = '0';
    this.root.appendChild(el);
    this.items.push({ el, anchor: ev.anchor, kind: ev.kind, born: now, life, dx, dy });
  }

  update(project: Projector) {
    const now = performance.now();
    this.items = this.items.filter((it) => {
      const age = now - it.born;
      if (age > it.life) {
        it.el.remove();
        return false;
      }
      const isSplat = it.kind === 'hit' || it.kind === 'miss' || it.kind === 'heal';
      project(it.anchor, this.tmp, isSplat ? 0.6 : 1.1);
      if (!this.tmp.visible) {
        it.el.style.opacity = '0';
        return true;
      }
      const p = age / it.life;
      let rise = 0;
      let scale = 1;
      if (it.kind === 'xp') rise = -50 * p;
      else if (it.kind === 'loot') rise = -36 * p;
      else if (it.kind === 'text') rise = -30 * p;
      else scale = age < 90 ? 0.6 + (age / 90) * 0.5 : age < 160 ? 1.1 - ((age - 90) / 70) * 0.1 : 1;
      const opacity = p > 0.7 ? 1 - (p - 0.7) / 0.3 : 1;
      it.el.style.opacity = String(opacity);
      it.el.style.transform = `translate(${this.tmp.x + it.dx}px, ${this.tmp.y + it.dy + rise}px) translate(-50%, -50%) scale(${scale})`;
      return true;
    });
  }

  clear() {
    this.items.forEach((i) => i.el.remove());
    this.items = [];
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
