import { useEffect, useRef } from 'react';
import { getZoneGates, getZoneNpcs, getZoneStations, navFor, resourcesFor, type SceneZone } from '../world/navigation.ts';
import { CHUNK_HALF, CHUNK_ORIGIN, CORRIDORS, OVERWORLD_ZONES, regionAt, RIDGE } from '../world/overworld.ts';
import type { MinimapState } from '../world/SceneManager.ts';

/** Minimap size (CSS px) and how many world units its radius shows. */
export const MINIMAP_SIZE = 88;
export const MINIMAP_RANGE = 15;
/** Redraw interval: ~12 Hz is smooth enough for a corner map and cheap on phones. */
export const MINIMAP_INTERVAL_MS = 80;

const GROUND: Record<SceneZone, string> = { farm: '#4f7f34', woods: '#2f4a26', crypt: '#45434c', peak: '#3a2e2c', vault: '#5a4a36' };
const WATER: Record<string, string> = { water: '#3f7fc8', canal: '#356a8a', lava: '#e0561c' };
const RES_COLOR = { tree: '#5fc04a', rock: '#b08a5a', fish: '#7ac8ff' } as const;

export interface MinimapFrame extends MinimapState {
  /** Camera yaw (the map turns with the view so "up" is always into the screen). */
  yaw: number;
}

/**
 * Draw one minimap frame: a circular, player-centred map rotated with the camera — terrain, river /
 * lava (+ bridge), resources, NPCs (gold), smithy stations, zone gates (cyan), ground loot pings
 * (gold / purple), monsters (red) and the hero's facing arrow — framed by a gold & stone ring.
 * Pure canvas calls (testable with a recording context).
 */
export function drawMinimap(ctx: CanvasRenderingContext2D, zone: SceneZone, f: MinimapFrame, size = MINIMAP_SIZE, t = 0) {
  const r = size / 2;
  const k = r / MINIMAP_RANGE; // px per world unit
  const px = f.player?.x ?? 0;
  const pz = f.player?.z ?? 0;
  const dot = (x: number, z: number, rad: number, color: string) => {
    ctx.beginPath();
    ctx.arc(x, z, rad / k, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(r, r, r - 1, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#16120e';
  ctx.fillRect(0, 0, size, size);
  ctx.translate(r, r);
  ctx.rotate(f.yaw);
  ctx.scale(k, k);
  ctx.translate(-px, -pz);
  if (f.overworld) {
    // v5: the whole continent in world coordinates — every chunk at its origin, the border roads and
    // the Farm / Peak ridge.
    for (const c of CORRIDORS) {
      ctx.fillStyle = '#8a7a5a';
      ctx.fillRect(c.rect.x0, c.rect.z0, c.rect.x1 - c.rect.x0, c.rect.z1 - c.rect.z0);
    }
    for (const z of OVERWORLD_ZONES) {
      const o = CHUNK_ORIGIN[z];
      ctx.save();
      ctx.translate(o.x, o.z);
      drawZoneLayer(ctx, z, dot, k, CHUNK_HALF);
      ctx.restore();
    }
    ctx.fillStyle = '#6a5e52';
    ctx.fillRect(RIDGE.x0, RIDGE.z - 0.8, RIDGE.x1 - RIDGE.x0, 1.6);
  } else drawZoneLayer(ctx, zone, dot, k);
  for (const l of f.loot) {
    const ping = 1 + 0.35 * Math.sin(t * 6 + l.x);
    dot(l.x, l.z, 2.4 * ping, l.rare ? '#c58cff' : '#ffd36a');
  }
  for (const m of f.monsters) dot(m.x, m.z, 2.2, '#e8402c');
  // hero: white arrow with a gold outline pointing along its facing
  if (f.player) {
    ctx.save();
    ctx.translate(px, pz);
    ctx.rotate(-f.player.facing);
    const s = 1 / k;
    ctx.beginPath();
    ctx.moveTo(0, 5.2 * s);
    ctx.lineTo(3.4 * s, -3 * s);
    ctx.lineTo(0, -1.4 * s);
    ctx.lineTo(-3.4 * s, -3 * s);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 1.1 * s;
    ctx.strokeStyle = '#d4a843';
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
  // Point through the connecting road, keeping the lettering upright as the camera turns.
  if (f.overworld && f.player) {
    const here = regionAt(f.player);
    for (const c of CORRIDORS) {
      if (here !== c.from && here !== c.to) continue;
      const next = here === c.from ? c.to : c.from;
      const exit = c.ends[here === c.from ? 1 : 0];
      const angle = Math.atan2(exit.z - pz, exit.x - px) + f.yaw;
      ctx.save();
      ctx.translate(r, r);
      ctx.rotate(angle);
      ctx.translate(r - 9, 0);
      ctx.fillStyle = '#f6d585';
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(1, -4);
      ctx.lineTo(1, 4);
      ctx.fill();
      ctx.translate(-4, 0);
      ctx.rotate(-angle);
      ctx.fillStyle = '#1a1714';
      ctx.beginPath();
      ctx.arc(0, 0, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f6d585';
      ctx.font = 'bold 8px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(next[0].toUpperCase(), 0, 0);
      ctx.restore();
    }
  }
  // gold & stone frame
  ctx.beginPath();
  ctx.arc(r, r, r - 2, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#5a5046';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(r, r, r - 0.75, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#d4a843';
  ctx.stroke();
}

type Dot = (x: number, z: number, rad: number, color: string) => void;

/** One zone's static layout in its local coordinates (ground, water + bridge, buildings, markers). */
function drawZoneLayer(ctx: CanvasRenderingContext2D, zone: SceneZone, dot: Dot, k: number, riverHalf?: number) {
  const nav = navFor(zone);
  if (riverHalf === undefined) riverHalf = nav.bounds.x1 + 4;
  // walkable ground
  const b = nav.bounds;
  ctx.fillStyle = GROUND[zone];
  ctx.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
  // river / canal / lava band and its bridge
  if (nav.water) {
    ctx.fillStyle = WATER[nav.water.kind] ?? WATER.water;
    ctx.fillRect(-riverHalf, nav.water.z0, riverHalf * 2, nav.water.z1 - nav.water.z0);
  }
  if (nav.bridge) {
    ctx.fillStyle = '#8a5a2e';
    ctx.fillRect(nav.bridge.x0, nav.bridge.z0, nav.bridge.x1 - nav.bridge.x0, nav.bridge.z1 - nav.bridge.z0);
  }
  // buildings / solid scenery (dim)
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  for (const c of nav.buildings) {
    ctx.beginPath();
    ctx.arc(c.x, c.z, c.r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const res of resourcesFor(zone)) dot(res.x, res.z, 2.3, RES_COLOR[res.kind]);
  for (const s of getZoneStations(zone)) dot(s.pos.x, s.pos.z, 2.6, s.kind === 'furnace' ? '#ff8a30' : '#9aa0a8');
  for (const n of getZoneNpcs(zone)) dot(n.pos.x, n.pos.z, 2.4, '#f2c64a');
  for (const g of getZoneGates(zone)) {
    ctx.fillStyle = '#5ff0f0';
    const w = 3 / k;
    if (g.side === 'north' || g.side === 'south') ctx.fillRect(g.pos.x - 1.6, g.pos.z - w / 2, 3.2, w);
    else ctx.fillRect(g.pos.x - w / 2, g.pos.z - 1.6, w, 3.2);
  }
}

/**
 * Live corner minimap (top-right of the 3D viewport). `pointer-events: none`, so it never blocks camera
 * drags or taps. Redraws on a ~12 Hz interval straight into one canvas (no React re-renders / layout),
 * and silently does nothing without a 2D context (jsdom / very old browsers).
 */
export default function Minimap({ zone, sample, size = MINIMAP_SIZE }: { zone: SceneZone; sample: () => MinimapFrame | null; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sampleRef = useRef(sample);
  sampleRef.current = sample;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const c = ctx;
    const t0 = performance.now();
    const draw = () => {
      const f = sampleRef.current();
      if (!f) return;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawMinimap(c, zone, f, size, (performance.now() - t0) / 1000);
    };
    draw();
    const iv = setInterval(draw, MINIMAP_INTERVAL_MS);
    return () => clearInterval(iv);
  }, [zone, size]);
  return (
    <canvas
      ref={ref}
      className="minimap absolute top-2 right-2 rounded-full pointer-events-none"
      style={{ width: size, height: size }}
      aria-hidden
      data-testid="minimap"
    />
  );
}
