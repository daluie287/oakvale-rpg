import type { NpcMarker } from '../engine/quests.ts';
import type { ZoneGate } from '../world/navigation.ts';

/** `→ Goblin Woods` / `← Oakvale Farm` */
export function gateLabel(gate: Pick<ZoneGate, 'side' | 'label'>): string {
  const arrow = { east: '\u2192', west: '\u2190', north: '\u2191', south: '\u2193' }[gate.side];
  return `${arrow} ${gate.label}`;
}

const MARKER: Record<Exclude<NpcMarker, null>, { glyph: string; label: string }> = {
  available: { glyph: '!', label: 'Quest available' },
  ready: { glyph: '?', label: 'Quest ready to turn in' },
  active: { glyph: '?', label: 'Quest in progress' },
};

/** Floating quest marker: gold `!` (available), bright gold `?` (ready), silver `?` (in progress). */
export function NpcMarkerBadge({ marker, size = 'md' }: { marker: NpcMarker | undefined; size?: 'sm' | 'md' }) {
  if (!marker) return null;
  const m = MARKER[marker];
  return (
    <span className={`npc-marker npc-marker-${marker} ${size === 'sm' ? 'npc-marker-sm' : ''}`} data-marker={marker} aria-label={m.label} title={m.label}>
      {m.glyph}
    </span>
  );
}
