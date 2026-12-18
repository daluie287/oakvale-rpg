import type { ZoneId } from '../engine/monsters.ts';
import type { Rect, Vec2 } from './navigation.ts';
/**
 * v5 unified overworld — pure, three-free coordinate system.
 *
 * The four biomes form one continuous 2 × 2 continent of 32 × 32 chunks:
 *
 *            x < 0             x > 0
 *   z < 0    Ashen Peak (NW)   Barrows Crypt (NE)
 *   z > 0    Oakvale Farm (SW) Goblin Woods (SE)
 *
 * Every zone keeps its v1–v4 local layout (walkable ±14 × ±12 around the chunk centre); local
 * coordinates map to the world by adding the chunk origin. Three open road corridors join the play
 * areas (Farm ↔ Woods, Woods ↔ Crypt, Crypt ↔ Peak); the Farm / Peak border is an impassable ridge.
 */

export const CHUNK_SIZE = 32;
export const CHUNK_HALF = CHUNK_SIZE / 2;

/** Overworld biomes, in walking order along the corridors. */
export const OVERWORLD_ZONES: readonly ZoneId[] = ['farm', 'woods', 'crypt', 'peak'];

/** Centre of each biome chunk in world coordinates. */
export const CHUNK_ORIGIN: Readonly<Record<ZoneId, Vec2>> = {
  farm: { x: -CHUNK_HALF, z: CHUNK_HALF },
  woods: { x: CHUNK_HALF, z: CHUNK_HALF },
  crypt: { x: CHUNK_HALF, z: -CHUNK_HALF },
  peak: { x: -CHUNK_HALF, z: -CHUNK_HALF },
};

/** The whole continent. */
export const WORLD_BOUNDS: Rect = { x0: -CHUNK_SIZE, z0: -CHUNK_SIZE, x1: CHUNK_SIZE, z1: CHUNK_SIZE };

export function isOverworldZone(zone: string): zone is ZoneId {
  return (OVERWORLD_ZONES as readonly string[]).includes(zone);
}

/** World rectangle covered by a biome chunk. */
export function chunkRect(zone: ZoneId): Rect {
  const o = CHUNK_ORIGIN[zone];
  return { x0: o.x - CHUNK_HALF, z0: o.z - CHUNK_HALF, x1: o.x + CHUNK_HALF, z1: o.z + CHUNK_HALF };
}

export function localToWorld(zone: ZoneId, p: Vec2): Vec2 {
  const o = CHUNK_ORIGIN[zone];
  return { x: p.x + o.x, z: p.z + o.z };
}

export function worldToLocal(zone: ZoneId, p: Vec2): Vec2 {
  const o = CHUNK_ORIGIN[zone];
  return { x: p.x - o.x, z: p.z - o.z };
}

/** The biome an overworld point belongs to (quadrant of the continent). */
export function regionAt(p: Vec2): ZoneId {
  const east = p.x >= 0;
  const south = p.z >= 0;
  if (south) return east ? 'woods' : 'farm';
  return east ? 'crypt' : 'peak';
}

/** Distance from `p` to a chunk's rectangle (0 inside it). */
export function chunkDistance(zone: ZoneId, p: Vec2): number {
  const r = chunkRect(zone);
  const dx = Math.max(r.x0 - p.x, 0, p.x - r.x1);
  const dz = Math.max(r.z0 - p.z, 0, p.z - r.z1);
  return Math.hypot(dx, dz);
}

/** Width of the smooth sky / fog / light blend around every region border. */
export const BIOME_BLEND_BAND = 10;

export type BiomeWeights = Record<ZoneId, number>;

function smoothstep(e0: number, e1: number, v: number) {
  const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Normalised biome weights at `p` (always sum to 1). Pure single-biome inside a chunk, blending smoothly
 * (C¹ smoothstep) across a `BIOME_BLEND_BAND`-wide band centred on each border.
 */
export function biomeWeightsAt(p: Vec2): BiomeWeights {
  const h = BIOME_BLEND_BAND / 2;
  const x = Number.isFinite(p.x) ? p.x : 0;
  const z = Number.isFinite(p.z) ? p.z : 0;
  const east = smoothstep(-h, h, x);
  const south = smoothstep(-h, h, z);
  return {
    farm: (1 - east) * south,
    woods: east * south,
    crypt: east * (1 - south),
    peak: (1 - east) * (1 - south),
  };
}

// ------------------------------------------------------------------ corridors

/** Half-width of every border road (≈ 6 units wide). */
export const CORRIDOR_HALF_WIDTH = 3;

export interface Corridor {
  id: string;
  /** The two biomes it joins (in walking order). */
  from: ZoneId;
  to: ZoneId;
  /** Open walkable rectangle spanning the border (overlaps both play areas). */
  rect: Rect;
  /** Road centre-line end points: inside `from`'s and `to`'s play area respectively. */
  ends: [Vec2, Vec2];
  /** Surface look of the road strip. */
  road: 'cobble' | 'forest' | 'volcanic';
}

const W = CORRIDOR_HALF_WIDTH;
export const CORRIDORS: readonly Corridor[] = [
  {
    // Oakvale Farm ↔ Goblin Woods: cobblestone road across x = 0 at z ≈ 16.
    id: 'farm_woods', from: 'farm', to: 'woods', road: 'cobble',
    rect: { x0: -2.6, x1: 2.6, z0: CHUNK_HALF - W, z1: CHUNK_HALF + W },
    ends: [{ x: -2.4, z: CHUNK_HALF }, { x: 2.4, z: CHUNK_HALF }],
  },
  {
    // Goblin Woods ↔ Barrows Crypt: forest-to-stone road across z = 0 at x ≈ 16.
    id: 'woods_crypt', from: 'woods', to: 'crypt', road: 'forest',
    rect: { x0: CHUNK_HALF - W, x1: CHUNK_HALF + W, z0: -4.6, z1: 4.6 },
    ends: [{ x: CHUNK_HALF, z: 4.4 }, { x: CHUNK_HALF, z: -4.4 }],
  },
  {
    // Barrows Crypt ↔ Ashen Peak: volcanic ridge road across x = 0 at z ≈ -16.
    id: 'crypt_peak', from: 'crypt', to: 'peak', road: 'volcanic',
    rect: { x0: -2.6, x1: 2.6, z0: -CHUNK_HALF - W, z1: -CHUNK_HALF + W },
    ends: [{ x: 2.4, z: -CHUNK_HALF }, { x: -2.4, z: -CHUNK_HALF }],
  },
];

export function inRect(r: Rect, p: Vec2, pad = 0): boolean {
  return p.x >= r.x0 - pad && p.x <= r.x1 + pad && p.z >= r.z0 - pad && p.z <= r.z1 + pad;
}

export function corridorAt(p: Vec2): Corridor | undefined {
  return CORRIDORS.find((c) => inRect(c.rect, p));
}

/** The corridor joining two neighbouring biomes (either direction). */
export function corridorBetween(a: ZoneId, b: ZoneId): Corridor | undefined {
  return CORRIDORS.find((c) => (c.from === a && c.to === b) || (c.from === b && c.to === a));
}

/**
 * Biomes visited walking from `a` to `b` (inclusive). The corridors form a chain
 * Farm – Woods – Crypt – Peak, so Farm → Peak goes the long way round the ridge.
 */
export function regionRoute(a: ZoneId, b: ZoneId): ZoneId[] {
  const ia = OVERWORLD_ZONES.indexOf(a);
  const ib = OVERWORLD_ZONES.indexOf(b);
  const out: ZoneId[] = [];
  const step = ib >= ia ? 1 : -1;
  for (let i = ia; i !== ib + step; i += step) out.push(OVERWORLD_ZONES[i]);
  return out;
}

/** Impassable Farm / Peak ridge: the border segment x ∈ [-32, 0] at z = 0. */
export const RIDGE: { x0: number; x1: number; z: number } = { x0: -CHUNK_SIZE, x1: 0, z: 0 };

// ------------------------------------------------------------------ lodestones

/** Fast Travel / Teleport destinations (walkable world points). */
export const LODESTONES: Readonly<Record<ZoneId, Vec2>> = {
  // Home Teleport: right beside Banker Maren and the Oakvale Farm bank chest.
  farm: localToWorld('farm', { x: 2.6, z: 5.4 }),
  // Goblin Woods clearing.
  woods: localToWorld('woods', { x: 0, z: 2.4 }),
  // Barrows Crypt entrance courtyard (inside the south archway).
  crypt: localToWorld('crypt', { x: 0, z: 8 }),
  // Ashen Peak ridge overlook.
  peak: localToWorld('peak', { x: -4, z: 4 }),
};

export const LODESTONE_NAMES: Readonly<Record<ZoneId, string>> = {
  farm: 'Home Teleport',
  woods: 'Goblin Woods Clearing',
  crypt: 'Crypt Courtyard',
  peak: 'Ridge Overlook',
};
