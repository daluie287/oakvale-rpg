import { useEffect, useState } from 'react';
import { canCastSpell, SPELLS, type SpellId } from '../engine/magic.ts';
import { level, maxMana, type Player } from '../engine/player.ts';
import { Bar } from './ui.tsx';

/** Small inline glyph per spell (no assets). */
function SpellGlyph({ id, color, size = 22 }: { id: SpellId; color: string; size?: number }) {
  const body =
    id === 'fireball' ? (
      <>
        <path d="M12 3c2 4 6 5 6 10a6 6 0 0 1-12 0c0-3 2-4 2-7 1 1 2 2 2 4 1-2 2-4 2-7z" fill={color} />
        <circle cx="12" cy="14" r="2.6" fill="#ffe7a0" />
      </>
    ) : id === 'frost_blast' ? (
      <g stroke={color} strokeWidth="2" strokeLinecap="round">
        <path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" />
        <path d="M12 3l-2 2M12 3l2 2M12 21l-2-2M12 21l2-2" stroke="#e9fbff" />
      </g>
    ) : id === 'lightning_bolt' ? (
      <path d="M13 2L5 13h5l-2 9 9-12h-5l3-8z" fill={color} stroke="#fff" strokeWidth="0.8" />
    ) : id === 'arcane_nova' ? (
      <g fill="none" stroke={color} strokeWidth="2">
        <circle cx="12" cy="12" r="3.2" fill="#ffd36a" stroke="none" />
        <circle cx="12" cy="12" r="6.5" />
        <circle cx="12" cy="12" r="9.5" strokeOpacity="0.55" />
      </g>
    ) : (
      <>
        <circle cx="12" cy="12" r="5" fill={color} />
        <circle cx="12" cy="12" r="8.5" fill="none" stroke={color} strokeOpacity="0.5" strokeWidth="1.5" />
        <circle cx="10.5" cy="10.5" r="1.6" fill="#fff" />
      </>
    );
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {body}
    </svg>
  );
}

/** Blue Mana bar (`mana / maxMana`). */
export function ManaBar({ player, height = 14 }: { player: Player; height?: number }) {
  const max = maxMana(player);
  return <Bar value={player.mana} max={max} color="#2f7fe0" back="#16233a" height={height} label={`${player.mana} / ${max}`} />;
}

/**
 * Milliseconds left on a cooldown ending at `until` (a `performance.now()` timestamp). Drops to 0
 * via a timer exactly when it expires, so the overlay unmounts instead of lingering.
 */
export function useCooldownLeft(until: number): number {
  const [left, setLeft] = useState(() => Math.max(0, until - performance.now()));
  useEffect(() => {
    const ms = until - performance.now();
    setLeft(Math.max(0, ms));
    if (ms <= 0) return;
    const t = setTimeout(() => setLeft(0), ms);
    return () => clearTimeout(t);
  }, [until]);
  return left;
}

/**
 * One-tap combat spell bar: 44px+ touch targets for all five spells with icon, Mana cost and the
 * Magic level lock. Locked / unaffordable spells are disabled. The cooldown sweep is mounted only
 * while the shared cooldown (ending at `cooldownUntil`, `cooldownMs` long) is actually running: a
 * remount mid-cooldown resumes the sweep where it was, an expired cooldown never replays, and
 * reduced-motion users get a subtle static dim that disappears when the cooldown ends.
 */
export default function SpellBar({ player, onCast, cooldownUntil = 0, cooldownMs }: {
  player: Player; onCast: (id: SpellId) => void; cooldownUntil?: number; cooldownMs: number;
}) {
  const left = useCooldownLeft(cooldownUntil);
  const cooling = left > 0;
  const magic = level(player, 'magic');
  return (
    <div className="grid grid-cols-5 gap-1" role="toolbar" aria-label="Spells" data-testid="spell-bar">
      {SPELLS.map((s) => {
        const locked = magic < s.level;
        const ready = canCastSpell(player, s.id);
        const reason = locked ? `Requires Magic Lv ${s.level}` : !ready ? `Needs ${s.mana} mana` : `Cast ${s.name}`;
        return (
          <button
            key={s.id}
            className="btn spell-btn flex flex-col items-center justify-center gap-0 px-0.5 py-1 leading-tight"
            style={{ borderColor: ready ? s.color : undefined }}
            disabled={!ready}
            onClick={() => onCast(s.id)}
            aria-label={`${s.name}: ${reason}`}
            title={reason}
            data-spell={s.id}
            data-cooling={cooling || undefined}
          >
            <SpellGlyph id={s.id} color={locked ? '#6a6460' : s.color} />
            <span className="text-[9px] truncate max-w-full">{s.name}</span>
            {locked ? (
              <span className="text-[9px] font-mono text-crimson" data-testid="spell-lock">
                Lv {s.level}
              </span>
            ) : (
              <span className={`text-[9px] font-mono ${player.mana >= s.mana ? 'text-[#7ab4ff]' : 'text-crimson'}`}>{s.mana} mp</span>
            )}
            {cooling && (
              <span
                key={cooldownUntil}
                className="spell-cd"
                data-testid="spell-cd"
                aria-hidden
                style={{ ['--cd' as string]: `${cooldownMs}ms`, animationDelay: `${Math.min(0, left - cooldownMs)}ms` }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
