/** Inline SVG icons — no external assets. */
import type { ReactNode } from 'react';
import { getItem, type IconId } from '../engine/items.ts';
import type { MonsterShape } from '../engine/monsters.ts';

function shade(hex: string, amt: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = Math.max(0, Math.min(255, ((n >> 16) & 255) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
  const b = Math.max(0, Math.min(255, (n & 255) + amt));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function glyph(icon: IconId, c: string): ReactNode {
  const d = shade(c, -50);
  const l = shade(c, 45);
  const stroke = { stroke: '#120e0a', strokeWidth: 1.2, strokeLinejoin: 'round' as const };
  switch (icon) {
    case 'sword':
      return (
        <g {...stroke}>
          <path d="M22 4 L26 4 L26 8 L12 22 L9 19 Z" fill={c} />
          <path d="M22 4 L26 4 L12 18 Z" fill={l} strokeWidth={0} />
          <path d="M6 18 L14 26 L12 28 L4 20 Z" fill="#6a5030" />
          <path d="M8 24 L4 28" stroke="#4a3220" strokeWidth={3} />
        </g>
      );
    case 'shield':
      return (
        <g {...stroke}>
          <path d="M16 3 L27 7 L26 17 Q24 25 16 29 Q8 25 6 17 L5 7 Z" fill={c} />
          <path d="M16 3 L16 29 Q8 25 6 17 L5 7 Z" fill={d} strokeWidth={0} opacity={0.5} />
          <circle cx={16} cy={15} r={3} fill="#d4a843" />
        </g>
      );
    case 'helm':
      return (
        <g {...stroke}>
          <path d="M6 22 Q6 6 16 5 Q26 6 26 22 L22 27 L10 27 Z" fill={c} />
          <path d="M9 15 L23 15 L23 18 L9 18 Z" fill="#120e0a" />
          <path d="M16 5 L16 13" stroke={l} strokeWidth={2} />
        </g>
      );
    case 'body':
      return (
        <g {...stroke}>
          <path d="M9 5 L13 4 Q16 7 19 4 L23 5 L29 11 L25 15 L24 13 L24 28 L8 28 L8 13 L7 15 L3 11 Z" fill={c} />
          <path d="M16 8 L16 27" stroke={d} strokeWidth={1.5} />
        </g>
      );
    case 'legs':
      return (
        <g {...stroke}>
          <path d="M8 4 L24 4 L25 28 L18 28 L16 12 L14 28 L7 28 Z" fill={c} />
          <path d="M8 4 L24 4 L24 7 L8 7 Z" fill={d} />
        </g>
      );
    case 'fish':
      return (
        <g {...stroke}>
          <path d="M4 16 Q12 6 22 12 L28 7 L27 16 L28 25 L22 20 Q12 26 4 16 Z" fill={c} />
          <circle cx={9} cy={14} r={1.4} fill="#120e0a" />
          <path d="M14 11 Q16 16 14 21" stroke={d} fill="none" />
        </g>
      );
    case 'meat':
      return (
        <g {...stroke}>
          <path d="M10 8 Q20 2 26 10 Q30 20 20 24 Q12 26 9 20 Q6 14 10 8 Z" fill={c} />
          <path d="M9 20 L4 27" stroke="#f0ead8" strokeWidth={3.5} />
          <circle cx={4} cy={27} r={2} fill="#f0ead8" />
          <path d="M14 10 Q20 8 23 13" stroke={l} fill="none" />
        </g>
      );
    case 'log':
      return (
        <g {...stroke}>
          <path d="M5 12 L23 6 L27 18 L9 24 Z" fill={c} />
          <ellipse cx={25} cy={12} rx={3.5} ry={6.3} transform="rotate(-18 25 12)" fill={l} />
          <ellipse cx={25} cy={12} rx={1.4} ry={2.6} transform="rotate(-18 25 12)" fill={d} strokeWidth={0} />
        </g>
      );
    case 'feather':
      return (
        <g {...stroke}>
          <path d="M24 4 Q30 14 18 22 L8 26 Q10 14 24 4 Z" fill={c} />
          <path d="M6 28 L22 8" stroke="#8a8070" strokeWidth={1.2} />
        </g>
      );
    case 'bone':
      return (
        <g {...stroke}>
          <path d="M8 22 L22 8" stroke="#120e0a" strokeWidth={6} strokeLinecap="round" />
          <path d="M8 22 L22 8" stroke={c} strokeWidth={4} strokeLinecap="round" />
          <circle cx={6} cy={21} r={3} fill={c} />
          <circle cx={9} cy={25} r={3} fill={c} />
          <circle cx={21} cy={5} r={3} fill={c} />
          <circle cx={25} cy={9} r={3} fill={c} />
        </g>
      );
    case 'hide':
      return (
        <g {...stroke}>
          <path d="M6 6 L12 8 L20 8 L26 6 L24 14 L27 24 L20 26 L12 26 L5 24 L8 14 Z" fill={c} />
          <circle cx={13} cy={15} r={3} fill={d} strokeWidth={0} />
          <circle cx={20} cy={19} r={2} fill={d} strokeWidth={0} />
        </g>
      );
    case 'gem':
      return (
        <g {...stroke}>
          <path d="M8 11 L12 5 L20 5 L24 11 L16 27 Z" fill={c} />
          <path d="M8 11 L24 11 M12 5 L14 11 L16 27 L18 11 L20 5" fill="none" stroke={l} strokeWidth={1} />
        </g>
      );
    case 'trophy':
      return (
        <g {...stroke}>
          <path d="M9 4 L23 4 L22 14 Q16 20 10 14 Z" fill={c} />
          <path d="M9 7 Q3 7 6 12 Q8 14 10 13 M23 7 Q29 7 26 12 Q24 14 22 13" fill="none" stroke={c} strokeWidth={2} />
          <path d="M14 18 L18 18 L19 24 L13 24 Z" fill={d} />
          <path d="M9 24 L23 24 L23 28 L9 28 Z" fill="#5a3a22" />
        </g>
      );
    case 'crown':
      return (
        <g {...stroke}>
          <path d="M4 24 L5 9 L11 16 L16 6 L21 16 L27 9 L28 24 Z" fill={c} />
          <circle cx={16} cy={18} r={2.2} fill="#d1304a" />
          <path d="M4 24 L28 24 L28 27 L4 27 Z" fill={d} />
        </g>
      );
    case 'bread':
      return (
        <g {...stroke}>
          <path d="M4 20 Q4 9 16 9 Q28 9 28 20 L28 24 L4 24 Z" fill={c} />
          <path d="M10 13 L12 17 M16 12 L17 16 M22 13 L21 17" stroke={d} />
        </g>
      );
    case 'burnt':
      return (
        <g {...stroke}>
          <path d="M6 18 Q8 8 16 9 Q26 8 26 18 Q24 26 16 25 Q8 26 6 18 Z" fill={c} />
          <path d="M12 14 L14 18 M18 13 L19 19" stroke="#000" />
        </g>
      );
    case 'ore':
      return (
        <g {...stroke}>
          <path d="M5 20 L8 11 L15 6 L24 8 L28 16 L25 25 L14 27 L7 25 Z" fill="#7a7670" />
          <path d="M8 11 L15 6 L24 8 L16 13 Z" fill="#9a968e" strokeWidth={0.8} />
          <path d="M11 15 L15 13 L17 17 L13 19 Z" fill={c} />
          <path d="M19 18 L23 16 L24 20 L20 22 Z" fill={c} />
          <path d="M13 22 L15 21 L16 24 L13 24 Z" fill={l} />
          <path d="M12 14 L14 15" stroke={l} strokeWidth={1} />
        </g>
      );
    case 'staff':
      return <g {...stroke}><path d="M6 28L22 9" stroke="#ae8056" strokeWidth={4} /><circle cx={23} cy={8} r={6} fill={c} /><circle cx={21} cy={6} r={2} fill={l} /></g>;
    case 'pickaxe':
      return (
        <g {...stroke}>
          <path d="M9 27 L23 9" stroke="#120e0a" strokeWidth={4.4} strokeLinecap="round" />
          <path d="M9 27 L23 9" stroke="#8a6238" strokeWidth={2.6} strokeLinecap="round" />
          <path d="M5 11 Q14 2 28 6 Q22 6 21 9 Q14 7 5 11 Z" fill={c} />
          <path d="M5 11 Q14 4 26 6" fill="none" stroke={l} strokeWidth={1} />
        </g>
      );
    case 'bar':
      return (
        <g {...stroke}>
          <path d="M4 20 L10 12 L28 12 L22 20 Z" fill={l} />
          <path d="M4 20 L22 20 L22 26 L4 26 Z" fill={c} />
          <path d="M22 20 L28 12 L28 18 L22 26 Z" fill={d} />
          <path d="M8 17 L24 17" stroke={shade(c, 70)} strokeWidth={1} />
        </g>
      );
    case 'bow':
      return (
        <g {...stroke}>
          <path d="M8 4 Q28 8 26 26" fill="none" stroke="#120e0a" strokeWidth={4} strokeLinecap="round" />
          <path d="M8 4 Q28 8 26 26" fill="none" stroke={c} strokeWidth={2.4} strokeLinecap="round" />
          <path d="M8 4 L26 26" stroke="#e8dcc8" strokeWidth={0.8} />
          <path d="M5 23 L19 13" stroke="#8a6238" strokeWidth={1.6} />
          <path d="M19 13 L17 12 L21 11 L20 15 Z" fill="#c3c7cc" strokeWidth={0.6} />
        </g>
      );
    case 'amulet':
      return (
        <g {...stroke}>
          <path d="M8 4 Q16 18 24 4" fill="none" stroke="#120e0a" strokeWidth={2.6} />
          <path d="M8 4 Q16 18 24 4" fill="none" stroke={c} strokeWidth={1.4} />
          <circle cx={16} cy={21} r={6} fill={c} />
          <circle cx={16} cy={21} r={3} fill="#2a6e7c" />
          <circle cx={15} cy={20} r={1} fill={l} strokeWidth={0} />
        </g>
      );
    case 'ring':
      return (
        <g {...stroke}>
          <ellipse cx={16} cy={20} rx={9} ry={7} fill="none" stroke="#120e0a" strokeWidth={4} />
          <ellipse cx={16} cy={20} rx={9} ry={7} fill="none" stroke="#d4a843" strokeWidth={2.4} />
          <path d="M11 10 L16 5 L21 10 L16 15 Z" fill={c} />
          <path d="M13 10 L16 7 L19 10" fill="none" stroke={l} strokeWidth={0.8} />
        </g>
      );
    case 'coins':
      return (
        <g {...stroke}>
          <ellipse cx={13} cy={21} rx={8} ry={4} fill="#b88d2e" />
          <ellipse cx={13} cy={18} rx={8} ry={4} fill="#d4a843" />
          <ellipse cx={19} cy={13} rx={8} ry={4} fill="#b88d2e" />
          <ellipse cx={19} cy={10} rx={8} ry={4} fill="#e8c35a" />
        </g>
      );
  }
}

export function ItemIcon({ id, size = 32 }: { id: string; size?: number }) {
  const def = getItem(id);
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-label={def.name} role="img">
      {glyph(def.icon, def.color)}
    </svg>
  );
}

export function CoinsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      {glyph('coins', '#d4a843')}
    </svg>
  );
}

export function MonsterGlyph({ shape, color, size = 64 }: { shape: MonsterShape; color: string; size?: number }) {
  const s = { stroke: '#0c0a08', strokeWidth: 1.5, strokeLinejoin: 'round' as const };
  let body: ReactNode;
  switch (shape) {
    case 'chicken':
      body = (
        <g {...s}>
          <ellipse cx={30} cy={38} rx={14} ry={11} fill={color} />
          <circle cx={42} cy={24} r={7} fill={color} />
          <path d="M48 23 L55 25 L48 27 Z" fill="#e8a020" />
          <path d="M40 16 L43 12 L46 17 Z" fill="#d0302a" />
          <path d="M26 48 L24 56 M34 48 L35 56" stroke="#e8a020" strokeWidth={2.5} />
        </g>
      );
      break;
    case 'rat':
      body = (
        <g {...s}>
          <ellipse cx={30} cy={42} rx={17} ry={9} fill={color} />
          <path d="M44 36 L58 42 L44 47 Z" fill={color} />
          <circle cx={42} cy={34} r={4} fill="#c08a8a" />
          <path d="M13 42 Q2 36 6 26" fill="none" stroke="#c08a8a" strokeWidth={2.5} />
          <circle cx={50} cy={40} r={1.5} fill="#ff3030" />
        </g>
      );
      break;
    case 'cow':
      body = (
        <g {...s}>
          <rect x={10} y={26} width={36} height={20} rx={4} fill={color} />
          <rect x={16} y={28} width={10} height={9} fill="#2a2420" />
          <rect x={44} y={20} width={13} height={14} rx={3} fill={color} />
          <path d="M45 20 L43 14 M56 20 L58 14" stroke="#e8dcc0" strokeWidth={2.5} />
          <rect x={13} y={46} width={5} height={10} fill={color} />
          <rect x={38} y={46} width={5} height={10} fill={color} />
        </g>
      );
      break;
    case 'wyrm':
      body = (
        <g {...s}>
          <path d="M8 46 Q20 30 34 38 Q44 44 50 26 L58 22 L56 32 Q50 50 34 50 Q20 52 8 46 Z" fill={color} />
          <path d="M26 36 L14 12 L36 30 Z" fill="#7a1a0a" />
          <circle cx={53} cy={26} r={1.8} fill="#ffe060" />
          <path d="M8 46 L2 52" stroke={color} strokeWidth={3} />
        </g>
      );
      break;
    default: {
      // humanoids
      const robe = shape === 'wizard' || shape === 'shaman';
      const big = shape === 'demon' || shape === 'king' || shape === 'gatekeeper';
      body = (
        <g {...s}>
          {shape === 'demon' && <path d="M20 26 L4 14 L12 34 Z M44 26 L60 14 L52 34 Z" fill="#4a120e" />}
          {robe ? (
            <path d="M24 24 L40 24 L46 56 L18 56 Z" fill={color} />
          ) : (
            <>
              <rect x={22} y={24} width={20} height={18} fill={shape === 'skeleton' ? color : shape === 'king' ? '#8a2a3a' : '#6a4a2a'} />
              <rect x={23} y={42} width={7} height={14} fill={shape === 'skeleton' ? color : '#3a2a1a'} />
              <rect x={34} y={42} width={7} height={14} fill={shape === 'skeleton' ? color : '#3a2a1a'} />
            </>
          )}
          <rect x={big ? 23 : 25} y={big ? 9 : 11} width={big ? 18 : 14} height={14} fill={shape === 'skeleton' ? color : color} />
          {(shape === 'goblin' || shape === 'king' || shape === 'gatekeeper' || shape === 'shaman') && (
            <path d="M25 15 L17 12 L25 20 Z M39 15 L47 12 L39 20 Z" fill={color} />
          )}
          {shape === 'wizard' && <path d="M22 12 L42 12 L32 -2 Z" fill={color} />}
          {shape === 'king' && <path d="M23 9 L23 3 L27 7 L32 1 L37 7 L41 3 L41 9 Z" fill="#e0b03a" />}
          {shape === 'demon' && <path d="M25 10 L22 2 L28 9 Z M39 10 L42 2 L36 9 Z" fill="#2a1a14" />}
          <rect x={28} y={15} width={3} height={3} fill={shape === 'skeleton' ? '#60ff90' : shape === 'wizard' ? '#c080ff' : '#111'} strokeWidth={0} />
          <rect x={34} y={15} width={3} height={3} fill={shape === 'skeleton' ? '#60ff90' : shape === 'wizard' ? '#c080ff' : '#111'} strokeWidth={0} />
          {(shape === 'wizard' || shape === 'shaman') && <path d="M48 20 L48 56" stroke="#3a2a1a" strokeWidth={3} />}
          {(shape === 'wizard' || shape === 'shaman') && <circle cx={48} cy={18} r={4} fill={shape === 'wizard' ? '#b060ff' : '#50ff80'} />}
          {shape === 'king' && <rect x={44} y={10} width={12} height={9} fill="#d4a843" />}
          {(shape === 'goblin' || shape === 'skeleton' || shape === 'gatekeeper') && <path d="M44 40 L54 22" stroke="#9a9a9a" strokeWidth={3} />}
        </g>
      );
    }
  }
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      {body}
    </svg>
  );
}

export function AdventurerGlyph({ color = '#3a5a8a', weapon = '#b0763a', size = 64 }: { color?: string; weapon?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <g stroke="#0c0a08" strokeWidth={1.5} strokeLinejoin="round">
        <rect x={25} y={10} width={14} height={14} fill="#e0b48c" />
        <rect x={25} y={8} width={14} height={4} fill="#5a3a1a" />
        <rect x={22} y={24} width={20} height={18} fill={color} />
        <rect x={23} y={42} width={7} height={14} fill="#4a3a2a" />
        <rect x={34} y={42} width={7} height={14} fill="#4a3a2a" />
        <path d="M44 38 L56 12" stroke={weapon} strokeWidth={3.5} />
        <path d="M16 26 L22 26 L22 40 L16 38 Z" fill={weapon} />
      </g>
    </svg>
  );
}

type UiIconName = 'sword' | 'skills' | 'bag' | 'gear' | 'party' | 'settings' | 'camera' | 'cube' | 'flat' | 'trophy' | 'wifi' | 'offline' | 'run' | 'heart' | 'close' | 'sound' | 'mute';

export function UiIcon({ name, size = 22 }: { name: UiIconName; size?: number }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const paths: Record<UiIconName, ReactNode> = {
    sword: <path {...p} d="M14.5 17.5 L3 6 V3 H6 L17.5 14.5 M13 19 L19 13 M16 16 L20 20 M19 21 L21 19" />,
    skills: <path {...p} d="M12 2 L15 8.5 L22 9.3 L17 14 L18.5 21 L12 17.5 L5.5 21 L7 14 L2 9.3 L9 8.5 Z" />,
    bag: <path {...p} d="M6 8 H18 L20 21 H4 Z M9 8 V6 A3 3 0 0 1 15 6 V8" />,
    gear: <path {...p} d="M12 3 L20 6 V12 C20 17 16 20 12 21 C8 20 4 17 4 12 V6 Z" />,
    party: (
      <g {...p}>
        <circle cx="9" cy="8" r="3" />
        <circle cx="17" cy="9" r="2.5" />
        <path d="M3 20 C3 15 6 13 9 13 C12 13 15 15 15 20 M15 14 C18 14 21 15.5 21 19" />
      </g>
    ),
    settings: (
      <g {...p}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </g>
    ),
    camera: <path {...p} d="M3 12 A9 9 0 1 0 6 5.3 M3 4 V9 H8" />,
    cube: <path {...p} d="M12 2 L21 7 V17 L12 22 L3 17 V7 Z M3 7 L12 12 L21 7 M12 12 V22" />,
    flat: <path {...p} d="M4 5 H20 V19 H4 Z M4 12 H20" />,
    trophy: <path {...p} d="M8 21 H16 M12 17 V21 M7 4 H17 V9 A5 5 0 0 1 7 9 Z M7 6 H4 V8 A3 3 0 0 0 7 11 M17 6 H20 V8 A3 3 0 0 1 17 11" />,
    wifi: <path {...p} d="M5 12.5 A10 10 0 0 1 19 12.5 M8.5 16 A5 5 0 0 1 15.5 16 M12 19.5 H12.01 M2 9 A15 15 0 0 1 22 9" />,
    offline: <path {...p} d="M2 2 L22 22 M8.5 16 A5 5 0 0 1 15.5 16 M12 19.5 H12.01 M5 12.5 A10 10 0 0 1 9 10" />,
    run: <path {...p} d="M13 4 A2 2 0 1 0 13 4.01 M7 21 L10 15 L13 17 L14 22 M6 12 L9 9 L13 9 L16 13 L19 13 M10 15 L11 10" />,
    heart: <path {...p} d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z" />,
    close: <path {...p} d="M6 6 L18 18 M18 6 L6 18" />,
    sound: <path {...p} d="M4 9 H8 L13 5 V19 L8 15 H4 Z M16.5 8.5 A5 5 0 0 1 16.5 15.5 M19 6 A8.5 8.5 0 0 1 19 18" />,
    mute: <path {...p} d="M4 9 H8 L13 5 V19 L8 15 H4 Z M17 9.5 L22 14.5 M22 9.5 L17 14.5" />,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {paths[name]}
    </svg>
  );
}
