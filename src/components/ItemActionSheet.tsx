import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { unmetRequirement } from '../engine/economy.ts';
import { getItem } from '../engine/items.ts';
import type { Player } from '../engine/player.ts';
import { SKILL_NAMES } from '../engine/xp.ts';
import { fmtNum } from '../lib/format.ts';
import { ItemIcon, UiIcon } from './Icons.tsx';

/** Mark the grid an item was selected from: taps inside it re-target the sheet instead of closing it. */
export const SHEET_ANCHOR = { 'data-sheet-anchor': '' } as const;

/**
 * Mobile-safe bottom sheet shared by the item and NPC sheets. It is `position: fixed` just above the
 * bottom tab bar (safe-area aware), so its buttons are always on screen on phones, whatever the scroll
 * position. A spacer of the same height is left in the page flow so nothing becomes unreachable
 * underneath it. Rendered into <body> so no ancestor transform can break `position: fixed`.
 * Closes via the X, Escape, or a tap outside the sheet and its anchor (`[data-sheet-anchor]`).
 */
export function BottomSheet({ label, testId, header, onClose, children }: {
  label: string; testId: string; header: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setH(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Focus: move it into the sheet on open; give it back to the originating control on close — but only
  // if it is still in the sheet (or was lost with it), never stealing it from e.g. the search box.
  // preventScroll so iOS never jumps the page to the fixed sheet or back to the opener.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = document.activeElement;
    const opener =
      document.querySelector<HTMLElement>('[data-sheet-anchor] [aria-pressed="true"]') ??
      (active instanceof HTMLElement && active !== document.body && !active.closest('.item-sheet') ? active : null);
    el.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (!opener?.isConnected) return;
      if (now && now !== document.body && !el.contains(now)) return;
      opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    // `click` (not pointerdown) so dragging to scroll the page never dismisses the sheet.
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || !(t instanceof Element)) return;
      if (ref.current?.contains(t) || t.closest('[data-sheet-anchor]')) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('click', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <>
      <div aria-hidden style={{ height: h }} data-testid={`${testId}-spacer`} />
      {createPortal(
        <div
          ref={ref}
          role="dialog"
          tabIndex={-1}
          aria-label={label}
          data-testid={testId}
          className="item-sheet fixed inset-x-0 z-[35] pl-safe pr-safe pointer-events-none outline-none"
        >
          <div className="panel max-w-2xl mx-auto p-2.5 pointer-events-auto overflow-y-auto scroll-thin max-h-[inherit] shadow-[0_-6px_18px_rgba(0,0,0,0.55)]">
            <div className="flex items-start gap-2 mb-1.5">
              <div className="flex-1 min-w-0 flex items-start gap-2">{header}</div>
              <button className="w-11 h-11 -m-1 shrink-0 flex items-center justify-center text-parch-dim" onClick={onClose} aria-label="Close">
                <UiIcon name="close" />
              </button>
            </div>
            {children}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Bottom sheet with the actions for the selected item (see BottomSheet). */
export function ItemActionSheet({ id, qty, subtitle, onClose, children }: {
  id: string; qty?: number; subtitle?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const def = getItem(id);
  return (
    <BottomSheet
      label={`${def.name} actions`}
      testId="item-sheet"
      onClose={onClose}
      header={
        <>
          <ItemIcon id={def.id} size={36} />
          <div className="flex-1 min-w-0">
            <div className="text-sm leading-tight">
              <span className="text-gold font-bold">{def.name}</span>
              {qty !== undefined && qty > 1 && <span className="text-parch-dim"> ×{fmtNum(qty)}</span>}
            </div>
            {subtitle && <div className="text-[11px] text-parch-dim leading-tight mt-0.5">{subtitle}</div>}
          </div>
        </>
      }
    >
      {children}
    </BottomSheet>
  );
}

/** Bonuses, level requirement and tool notes for an item, shown in the sheet. */
export function ItemDetails({ id, player }: { id: string; player: Player }) {
  const def = getItem(id);
  const unmet = unmetRequirement(player, id);
  return (
    <div className="text-[11px] font-mono text-parch-dim mb-1.5 flex flex-wrap gap-x-2 gap-y-0.5">
      {def.bonuses && (
        <span>
          Atk +{def.bonuses.att} · Str +{def.bonuses.str} · Def +{def.bonuses.def}
        </span>
      )}
      {(def.magicBonus || def.manaBonus) && (
        <span className="text-[#a9b8ff]" data-testid="magic-note">
          Magic +{def.magicBonus ?? 0} · Mana +{def.manaBonus ?? 0}
        </span>
      )}
      {def.heal && <span>Heals {def.heal}</span>}
      {def.kind === 'tool' && (
        <span className="text-parch" data-testid="tool-note">
          {def.speed ? `${def.speed}x mining speed · ` : ''}Used automatically when mining — no need to equip.
        </span>
      )}
      {def.req &&
        (unmet ? (
          <span className="text-[#ff8a7a]" data-testid="req-unmet">
            Requires {SKILL_NAMES[unmet.skill]} Lv {unmet.level}
          </span>
        ) : (
          <span className="text-heal">
            {SKILL_NAMES[def.req.skill]} Lv {def.req.level} ✓
          </span>
        ))}
    </div>
  );
}

/** Equip button for the sheet: disabled with the reason when a level requirement is not met. */
export function EquipButton({ id, player, onEquip }: { id: string; player: Player; onEquip: () => void }) {
  const def = getItem(id);
  if (!def.slot) return null;
  const unmet = unmetRequirement(player, id);
  return (
    <button
      className="btn btn-gold text-sm"
      onClick={onEquip}
      disabled={!!unmet}
      title={unmet ? `Requires ${SKILL_NAMES[unmet.skill]} level ${unmet.level}` : undefined}
    >
      {unmet ? `Equip (${SKILL_NAMES[unmet.skill]} ${unmet.level})` : 'Equip'}
    </button>
  );
}
