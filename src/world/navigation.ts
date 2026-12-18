import { ZONE_MAP, type ZoneId } from '../engine/monsters.ts';
import {
  CORRIDORS, LODESTONES, OVERWORLD_ZONES, WORLD_BOUNDS, corridorAt, corridorBetween, inRect, isOverworldZone, localToWorld, regionAt, regionRoute, worldToLocal,
} from './overworld.ts';
import type { NPCS } from '../engine/questData.ts';
/**
 * Pure world navigation for tap-to-walk: walkable bounds, river / lava obstacle bands,
 * bridge crossings, building blockers and simple waypoint pathing.
 * Zero three.js / WebGL dependencies so Vitest can test it and the 2D fallback can use it.
 */

export type SceneZone = 'farm' | 'woods' | 'crypt' | 'peak' | 'vault';

export interface Vec2 {
  x: number;
  z: number;
}

export interface Rect {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

export interface Circle {
  x: number;
  z: number;
  r: number;
}

export type WaterKind = 'water' | 'canal' | 'lava';
export type BridgeKind = 'wood' | 'stone' | 'basalt';

/** An impassable band spanning the full zone width (z0 < z1). */
export interface WaterBand {
  z0: number;
  z1: number;
  kind: WaterKind;
}

export interface NavMap {
  bounds: Rect;
  water: WaterBand | null;
  /** Walkable crossing rectangle over the water band. */
  bridge: (Rect & { kind: BridgeKind }) | null;
  /** Everything that blocks movement: `buildings` followed by the solid scenery footprints. */
  blockers: Circle[];
  /** Buildings / pools (zones.ts places a building model on each). */
  buildings: Circle[];
}

/** Walkable area of every zone. */
export const NAV_BOUNDS: Rect = { x0: -14, z0: -12, x1: 14, z1: 12 };
/** How far from an edge clamped points / waypoints are kept. */
export const EDGE_MARGIN = 0.35;
/** Half-width of every bridge deck. */
export const BRIDGE_HALF_WIDTH = 1.1;

const RIVER: [number, number] = [-8.2, -6.4];

function bridgeAt(x: number, kind: BridgeKind, band: [number, number] = RIVER) {
  return { x0: x - BRIDGE_HALF_WIDTH, x1: x + BRIDGE_HALF_WIDTH, z0: band[0] - 0.4, z1: band[1] + 0.4, kind };
}

/**
 * Collision footprint for a straight wall / fence from (x0, z0) to (x1, z1): a chain of overlapping
 * circles (spacing ≤ 1.6 r, so the chain is solid and pathing can't slip between links).
 */
export function wallFootprint(x0: number, z0: number, x1: number, z1: number, r: number): Circle[] {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.ceil(len / (r * 1.6)));
  const out: Circle[] = [];
  for (let i = 0; i <= n; i++) out.push({ x: x0 + ((x1 - x0) * i) / n, z: z0 + ((z1 - z0) * i) / n, r });
  return out;
}

/** Solid scenery placed by zones.ts (single source of truth for both the props and their collision). */
export interface Barricade {
  x: number;
  z: number;
  /** Rotation about Y (radians) as placed in the scene. */
  ry: number;
}
export interface Pillar {
  x: number;
  z: number;
  broken: boolean;
}
/** Farm pasture fence inside the play area. */
export const FARM_FENCE: [number, number, number, number] = [-7, 8.5, -3, 8.5];
export const WOODS_BARRICADES: Barricade[] = [
  { x: -12.2, z: 6, ry: 1.3 },
  { x: 12.3, z: 5, ry: -1.3 },
];
/** Half-length of a barricade's crossbar (along its local x axis). */
export const BARRICADE_HALF = 1.1;
export const CRYPT_PILLARS: Pillar[] = [
  { x: -12.5, z: 3, broken: false },
  { x: 12.5, z: 3, broken: true },
  { x: -12.5, z: -3.5, broken: true },
  { x: 12.5, z: -4, broken: false },
  { x: -6, z: 10.5, broken: false },
  { x: 6, z: 10.5, broken: true },
];
/** Pillar base (0.85 box) plus the rubble beside broken ones. */
export const PILLAR_RADIUS = 0.8;
/**
 * Crypt ruined walls [x, z, length, ry]. All sit just outside the walkable bounds
 * (|x| > 14 or z < -12), so they frame the courtyard without blocking it.
 */
export const CRYPT_WALLS: [number, number, number, number][] = [
  [-14.45, 8, 5, Math.PI / 2],
  [14.45, -10, 4, Math.PI / 2],
  [-4, -12.6, 5, 0],
];

function barricadeFootprint(b: Barricade): Circle[] {
  // three.js rotation.y = ry maps local +x to (cos ry, -sin ry) in (x, z).
  const dx = Math.cos(b.ry) * BARRICADE_HALF;
  const dz = -Math.sin(b.ry) * BARRICADE_HALF;
  return wallFootprint(b.x - dx, b.z - dz, b.x + dx, b.z + dz, 0.45);
}

const BUILDINGS: Record<SceneZone, Circle[]> = {
  farm: [{ x: -10.5, z: -10.1, r: 1.2 }], // cottage
  woods: [
    { x: -11, z: -2.6, r: 1.5 }, // goblin huts
    { x: 11, z: -3.4, r: 1.5 },
  ],
  crypt: [{ x: 10.8, z: -10.1, r: 1.1 }], // mausoleum
  peak: [
    { x: 9, z: 2.6, r: 1.5 }, // hot spring pools
    { x: -9.8, z: -10.1, r: 1.1 },
  ],
  vault: [],
};

/** Smithing stations: tap one to walk over and open the Smithing view. */
export type StationKind = 'furnace' | 'anvil';
export interface SmithyStation {
  kind: StationKind;
  /** Picking / goal key: `station:<kind>`. */
  key: string;
  label: string;
  pos: Vec2;
  /** Solid footprint radius (nav blocker). */
  r: number;
  /** Where the hero stands to use it. */
  stand: Vec2;
}
const station = (kind: StationKind, label: string, x: number, z: number, r: number, stand: Vec2): SmithyStation => ({
  kind, key: `station:${kind}`, label, pos: { x, z }, r, stand,
});
/** Blacksmith Borin's smithy in Oakvale Farm: furnace to his north-east, anvil at his side. */
export const SMITHY_STATIONS: Record<SceneZone, readonly SmithyStation[]> = {
  farm: [
    station('furnace', 'Furnace', 7.6, 5.6, 0.85, { x: 6.5, z: 6.7 }),
    station('anvil', 'Anvil', 6.3, 3.3, 0.45, { x: 6.3, z: 4.3 }),
  ],
  woods: [],
  crypt: [],
  peak: [],
  vault: [],
};
export const stationKey = (kind: StationKind) => `station:${kind}`;
export const isStationKey = (key: string) => key.startsWith('station:');
export function getZoneStations(zone: SceneZone): readonly SmithyStation[] {
  return SMITHY_STATIONS[zone];
}

const SCENERY: Record<SceneZone, Circle[]> = {
  farm: [...wallFootprint(...FARM_FENCE, 0.4), ...SMITHY_STATIONS.farm.map((s) => ({ x: s.pos.x, z: s.pos.z, r: s.r }))],
  woods: WOODS_BARRICADES.flatMap(barricadeFootprint),
  crypt: CRYPT_PILLARS.map((p) => ({ x: p.x, z: p.z, r: PILLAR_RADIUS })),
  peak: [],
  vault: [],
};

export const GATE_TRIGGER_RADIUS = 1.2;
export type GateSide = 'east' | 'west' | 'north' | 'south';
export interface ZoneGate {
  id: string;
  side: GateSide;
  targetZone: ZoneId;
  spawnGateId: string;
  label: string;
  pos: Vec2;
  spawnPoint: Vec2;
}

const OPPOSITE: Record<GateSide, GateSide> = { east: 'west', west: 'east', north: 'south', south: 'north' };
/** Gate centre (local) per side: east / west sit 12.6 from the centre, north / south 11 (the play area is 28 × 24). */
const GATE_POS: Record<GateSide, Vec2> = { east: { x: 12.6, z: 0 }, west: { x: -12.6, z: 0 }, north: { x: 0, z: -11 }, south: { x: 0, z: 11 } };
/** Arrivals step this far inward from the gate (out of its trigger radius). */
const GATE_SPAWN_INSET = 2.2;

/** Unit vector pointing out of the zone through a gate on `side`. */
export function gateOutward(side: GateSide): Vec2 {
  return side === 'east' ? { x: 1, z: 0 } : side === 'west' ? { x: -1, z: 0 } : side === 'north' ? { x: 0, z: -1 } : { x: 0, z: 1 };
}

function gate(zone: ZoneId, side: GateSide, targetZone: ZoneId): ZoneGate {
  const pos = GATE_POS[side];
  const out = gateOutward(side);
  return {
    id: `gate_${zone}_${side}`, side, targetZone,
    spawnGateId: `gate_${targetZone}_${OPPOSITE[side]}`,
    label: ZONE_MAP[targetZone].name,
    pos: { ...pos },
    spawnPoint: { x: pos.x - out.x * GATE_SPAWN_INSET, z: pos.z - out.z * GATE_SPAWN_INSET },
  };
}

/**
 * v5 overworld layout (see overworld.ts): Farm (SW) ↔ Woods (SE) ↔ Crypt (NE) ↔ Peak (NW).
 * Each archway sits at the play-area end of the open border road it opens onto.
 */
const gates: Record<SceneZone, readonly ZoneGate[]> = {
  farm: [gate('farm', 'east', 'woods')],
  woods: [gate('woods', 'west', 'farm'), gate('woods', 'north', 'crypt')],
  crypt: [gate('crypt', 'south', 'woods'), gate('crypt', 'west', 'peak')],
  peak: [gate('peak', 'east', 'crypt')],
  vault: [],
};

export function getZoneGates(zoneId: SceneZone) {
  return gates[zoneId];
}

export function getGateSpawnPoint(zoneId: SceneZone, gateId: string) {
  return gates[zoneId].find(g => g.id === gateId)?.spawnPoint;
}

export function findTriggeredGate(zoneId: SceneZone, pos: Vec2, triggerRadius = GATE_TRIGGER_RADIUS) {
  return gates[zoneId].find(g => Math.hypot(pos.x - g.pos.x, pos.z - g.pos.z) <= triggerRadius);
}

export type NpcId = keyof typeof NPCS;
/**
 * A placed NPC; `prop` is the small anvil / bank chest beside it. Like monsters, NPCs and their props
 * are not nav blockers (their spots stay walkable so the hero can always walk up and talk).
 */
export interface ZoneNpc {
  npcId: NpcId;
  pos: Vec2;
  prop?: { kind: 'anvil' | 'chest'; x: number; z: number };
}
export const ZONE_NPCS: Record<SceneZone, readonly ZoneNpc[]> = {
  farm: [
    { npcId: 'rowan', pos: { x: -3, z: 3 } },
    // Borin's smithy (furnace + anvil) is a pair of tappable stations: see SMITHY_STATIONS.
    { npcId: 'borin', pos: { x: 5, z: 4 } },
    { npcId: 'maren', pos: { x: 2, z: 4 }, prop: { kind: 'chest', x: 1.05, z: 3.75 } },
    // Slayer Master: open ground north of the village square (clear of the fence, river, gate and other NPCs).
    { npcId: 'master_thorne', pos: { x: -1, z: 6.4 } },
  ],
  woods: [{ npcId: 'lyra', pos: { x: -5, z: 3 } }],
  crypt: [{ npcId: 'kael', pos: { x: 5, z: 3 } }],
  peak: [{ npcId: 'kael', pos: { x: -9, z: 2.5 } }],
  vault: [],
};

export function getZoneNpcs(zoneId: SceneZone): readonly ZoneNpc[] {
  return ZONE_NPCS[zoneId];
}

/** Stone archway pillars sit this far either side of the gate centre (along z); they are solid. */
export const GATE_PILLAR_OFFSET = 1.45;
export const GATE_PILLAR_RADIUS = 0.3;

/** Pillar centres of a gate archway (along the border it spans). */
export function gatePillars(g: ZoneGate): Vec2[] {
  const alongZ = g.side === 'east' || g.side === 'west';
  return [-1, 1].map((s) => (alongZ ? { x: g.pos.x, z: g.pos.z + s * GATE_PILLAR_OFFSET } : { x: g.pos.x + s * GATE_PILLAR_OFFSET, z: g.pos.z }));
}

function gateBlockers(zone: SceneZone): Circle[] {
  return gates[zone].flatMap((g) => gatePillars(g).map((p) => ({ ...p, r: GATE_PILLAR_RADIUS })));
}

/** Where the hero stands to talk to an NPC: in front of it, on the side the hero approaches from. */
export function npcTalkPoint(npc: ZoneNpc, from: Vec2): Vec2 {
  let dx = from.x - npc.pos.x;
  let dz = from.z - npc.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-3) {
    dx = 0;
    dz = 1;
  } else {
    dx /= d;
    dz /= d;
  }
  return { x: npc.pos.x + dx * 1.05, z: npc.pos.z + dz * 1.05 };
}

function navMap(zone: SceneZone, water: WaterKind | null, bridge: NavMap['bridge']): NavMap {
  return {
    bounds: NAV_BOUNDS,
    water: water ? { z0: RIVER[0], z1: RIVER[1], kind: water } : null,
    bridge,
    buildings: BUILDINGS[zone],
    blockers: [...BUILDINGS[zone], ...SCENERY[zone], ...gateBlockers(zone)],
  };
}

export const NAV_MAPS: Record<SceneZone, NavMap> = {
  farm: navMap('farm', 'water', bridgeAt(3, 'wood')),
  woods: navMap('woods', 'water', bridgeAt(-3, 'wood')),
  crypt: navMap('crypt', 'canal', bridgeAt(0, 'stone')),
  peak: navMap('peak', 'lava', bridgeAt(2.5, 'basalt')),
  vault: navMap('vault', null, null),
};

export function navFor(zone: SceneZone): NavMap {
  return NAV_MAPS[zone];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function onBridge(nav: NavMap, p: Vec2): boolean {
  const b = nav.bridge;
  return !!b && p.x >= b.x0 && p.x <= b.x1 && p.z >= b.z0 && p.z <= b.z1;
}

export function inWater(nav: NavMap, p: Vec2): boolean {
  const w = nav.water;
  return !!w && p.z > w.z0 && p.z < w.z1 && !onBridge(nav, p);
}

function inBounds(nav: NavMap, p: Vec2): boolean {
  const b = nav.bounds;
  return p.x >= b.x0 && p.x <= b.x1 && p.z >= b.z0 && p.z <= b.z1;
}

export function isWalkable(nav: NavMap, p: Vec2): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) return false;
  if (!inBounds(nav, p) || inWater(nav, p)) return false;
  return !nav.blockers.some((c) => Math.hypot(p.x - c.x, p.z - c.z) < c.r);
}

/**
 * Nearest walkable point to `p`: clamps into the zone bounds, pushes points out of buildings,
 * and snaps taps inside water / lava to the nearest bank (or onto the bridge deck if closer).
 */
export function clampToWalkable(nav: NavMap, p: Vec2): Vec2 {
  const b = nav.bounds;
  const x0 = Number.isFinite(p.x) ? p.x : 0;
  const z0 = Number.isFinite(p.z) ? p.z : 0;
  let q: Vec2 = { x: clamp(x0, b.x0 + EDGE_MARGIN, b.x1 - EDGE_MARGIN), z: clamp(z0, b.z0 + EDGE_MARGIN, b.z1 - EDGE_MARGIN) };
  for (let pass = 0; pass < 3; pass++) {
    for (const c of nav.blockers) {
      const dx = q.x - c.x;
      const dz = q.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d >= c.r) continue;
      const r = c.r + 0.15;
      // Push outward (pick "towards the player side" (+z) when exactly at the centre).
      q = d < 1e-6 ? { x: c.x, z: c.z + r } : { x: c.x + (dx / d) * r, z: c.z + (dz / d) * r };
      q = { x: clamp(q.x, b.x0 + EDGE_MARGIN, b.x1 - EDGE_MARGIN), z: clamp(q.z, b.z0 + EDGE_MARGIN, b.z1 - EDGE_MARGIN) };
    }
    const w = nav.water;
    if (w && inWater(nav, q)) {
      const candidates: Vec2[] = [
        { x: q.x, z: w.z0 - EDGE_MARGIN },
        { x: q.x, z: w.z1 + EDGE_MARGIN },
      ];
      const br = nav.bridge;
      if (br) candidates.push({ x: clamp(q.x, br.x0 + EDGE_MARGIN, br.x1 - EDGE_MARGIN), z: q.z });
      let best = candidates[0];
      let bestD = Infinity;
      for (const c of candidates) {
        const d = Math.hypot(c.x - q.x, c.z - q.z);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      q = best;
    }
    if (isWalkable(nav, q)) break;
  }
  return q;
}

/** -1 = north bank (z < water.z0), 1 = south bank (z > water.z1), 0 = on the bridge / no river. */
export function riverSide(nav: NavMap, p: Vec2): -1 | 0 | 1 {
  const w = nav.water;
  if (!w) return 0;
  if (p.z <= w.z0) return -1;
  if (p.z >= w.z1) return 1;
  return 0;
}

/** True if the straight segment a→b crosses the water band only over the bridge deck. */
function crossesOnBridge(nav: NavMap, a: Vec2, b: Vec2): boolean {
  const w = nav.water;
  const br = nav.bridge;
  if (!w) return true;
  if (!br) return false;
  const xAt = (z: number) => (Math.abs(b.z - a.z) < 1e-9 ? a.x : a.x + ((z - a.z) / (b.z - a.z)) * (b.x - a.x));
  const lo = br.x0 + 0.1;
  const hi = br.x1 - 0.1;
  const zs = [Math.max(Math.min(a.z, b.z), w.z0), Math.min(Math.max(a.z, b.z), w.z1)];
  return zs.every((z) => {
    const x = xAt(z);
    return x >= lo && x <= hi;
  });
}

function segmentHitsBlocker(c: Circle, a: Vec2, b: Vec2, pad = 0): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 < 1e-12 ? 0 : clamp(((c.x - a.x) * dx + (c.z - a.z) * dz) / len2, 0, 1);
  return Math.hypot(a.x + dx * t - c.x, a.z + dz * t - c.z) < c.r + pad;
}

/** True if a→b never enters a building or the water (except over the bridge). */
export function segmentClear(nav: NavMap, a: Vec2, b: Vec2): boolean {
  if (nav.blockers.some((c) => segmentHitsBlocker(c, a, b))) return false;
  const sa = riverSide(nav, a);
  const sb = riverSide(nav, b);
  if (!nav.water) return true;
  if (sa === sb && sa !== 0) return true;
  return crossesOnBridge(nav, a, b);
}

const RING = 12;

/**
 * Shortest detour around buildings: tiny visibility graph over points ringed around each
 * blocker (chords between neighbours stay clear of the circle). Falls back to a straight line.
 */
function avoidBlockers(nav: NavMap, a: Vec2, b: Vec2): Vec2[] {
  if (!nav.blockers.some((c) => segmentHitsBlocker(c, a, b))) return [b];
  const nodes: Vec2[] = [a, b];
  for (const c of nav.blockers) {
    const R = (c.r + 0.3) / Math.cos(Math.PI / RING);
    for (let i = 0; i < RING; i++) {
      const ang = (i / RING) * Math.PI * 2;
      const p = { x: c.x + Math.cos(ang) * R, z: c.z + Math.sin(ang) * R };
      if (isWalkable(nav, p)) nodes.push(p);
    }
  }
  const n = nodes.length;
  const dist = new Array<number>(n).fill(Infinity);
  const prev = new Array<number>(n).fill(-1);
  const done = new Array<boolean>(n).fill(false);
  dist[0] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || u === 1) break;
    done[u] = true;
    for (let v = 0; v < n; v++) {
      if (done[v] || v === u) continue;
      const d = dist[u] + Math.hypot(nodes[v].x - nodes[u].x, nodes[v].z - nodes[u].z);
      if (d < dist[v] && segmentClear(nav, nodes[u], nodes[v])) {
        dist[v] = d;
        prev[v] = u;
      }
    }
  }
  if (!Number.isFinite(dist[1])) return [b];
  const out: Vec2[] = [];
  for (let v = 1; v > 0; v = prev[v]) out.unshift(nodes[v]);
  return out;
}

/**
 * Waypoints from `from` to (the walkable point nearest) `to`, excluding `from`.
 * Same side of the river (or a straight line over the bridge) → direct.
 * Otherwise route through the bridge: near-bank end → far-bank end → target.
 */
export function findPath(nav: NavMap, from: Vec2, to: Vec2): Vec2[] {
  return routeWalkable(nav, clampToWalkable(nav, from), clampToWalkable(nav, to));
}

// World endpoints are already walkable, including the strip inside EDGE_MARGIN.
function routeWalkable(nav: NavMap, start: Vec2, target: Vec2): Vec2[] {
  const w = nav.water;
  const br = nav.bridge;
  const sa = riverSide(nav, start);
  const sb = riverSide(nav, target);
  let pts: Vec2[];
  if (!w || sa === sb || crossesOnBridge(nav, start, target)) {
    pts = [target];
  } else if (!br) {
    // No crossing exists: stay on our bank, as close as possible.
    pts = [clampToWalkable(nav, { x: target.x, z: sa < 0 ? w.z0 - EDGE_MARGIN : w.z1 + EDGE_MARGIN })];
  } else {
    const cx = (br.x0 + br.x1) / 2;
    const north: Vec2 = { x: cx, z: br.z0 - 0.15 };
    const south: Vec2 = { x: cx, z: br.z1 + 0.15 };
    if (sa === 0) pts = [sb < 0 ? north : south, target];
    else if (sb === 0) pts = [sa < 0 ? north : south, target];
    else pts = sa < 0 ? [north, south, target] : [south, north, target];
  }
  // Expand each leg around buildings.
  const out: Vec2[] = [];
  let prev = start;
  for (const p of pts) {
    const leg = avoidBlockers(nav, prev, p);
    out.push(...leg);
    prev = p;
  }
  // Drop degenerate zero-length waypoints (except the final target).
  return out.filter((p, i) => i === out.length - 1 || Math.hypot(p.x - (i ? out[i - 1].x : start.x), p.z - (i ? out[i - 1].z : start.z)) > 1e-3);
}

export function pathLength(from: Vec2, path: Vec2[]): number {
  let d = 0;
  let prev = from;
  for (const p of path) {
    d += Math.hypot(p.x - prev.x, p.z - prev.z);
    prev = p;
  }
  return d;
}

/** Height of the walking surface (bridge decks are gently arched). */
export function surfaceY(nav: NavMap, p: Vec2): number {
  const b = nav.bridge;
  if (!b || !onBridge(nav, p)) return 0;
  const len = b.z1 - b.z0;
  const z = p.z - (b.z0 + b.z1) / 2;
  return 0.1 + 0.18 * Math.cos(((z / len) * Math.PI) / 1.05);
}

// ------------------------------------------------------------------ layout

/** A tappable resource (tree / ore rock / fishing spot) placed in a zone. */
export interface WorldResource {
  /** Stable key used for picking: `res:<zone>:<nodeId>`. */
  key: string;
  nodeId: string;
  kind: 'tree' | 'rock' | 'fish';
  x: number;
  z: number;
  /** Where the player stands to work this node. */
  stand: Vec2;
}

const res = (zone: SceneZone, nodeId: string, kind: WorldResource['kind'], x: number, z: number, sx: number, sz: number): WorldResource => ({
  key: `res:${zone}:${nodeId}`,
  nodeId,
  kind,
  x,
  z,
  stand: { x: sx, z: sz },
});

export const ZONE_RESOURCES: Record<SceneZone, WorldResource[]> = {
  farm: [
    res('farm', 'tree', 'tree', -6.6, 1.0, -5.6, 1.6),
    res('farm', 'oak', 'tree', -9.2, -3.4, -8.1, -2.8),
    res('farm', 'copper_rock', 'rock', 6.6, 1.0, 5.6, 1.6),
    res('farm', 'iron_rock', 'rock', 7.6, -10.2, 6.6, -9.6),
    res('farm', 'shrimp_spot', 'fish', -3.6, -7.0, -3.6, -5.8),
    res('farm', 'trout_spot', 'fish', 9.2, -7.6, 9.2, -8.8),
  ],
  woods: [
    res('woods', 'oak', 'tree', -8.2, 0.6, -7.2, 1.2),
    res('woods', 'willow', 'tree', 6.2, -10.2, 5.2, -9.6),
    res('woods', 'iron_rock', 'rock', 7.2, 0.6, 6.2, 1.2),
    res('woods', 'coal_rock', 'rock', -8.2, -10.2, -7.2, -9.6),
    res('woods', 'trout_spot', 'fish', 3.6, -7.0, 3.6, -5.8),
    res('woods', 'lobster_spot', 'fish', -9.2, -7.6, -9.2, -8.8),
  ],
  crypt: [
    res('crypt', 'willow', 'tree', -7.6, 1.0, -6.6, 1.6),
    res('crypt', 'maple', 'tree', 6.8, -10.2, 5.8, -9.6),
    res('crypt', 'coal_rock', 'rock', 7.2, 1.0, 6.2, 1.6),
    res('crypt', 'mithril_rock', 'rock', -7.6, -10.2, -6.6, -9.6),
  ],
  peak: [
    res('peak', 'adamantite_rock', 'rock', -7.2, 0.6, -6.2, 1.2),
    res('peak', 'runite_rock', 'rock', 6.6, -10.2, 5.6, -9.6),
    res('peak', 'lobster_spot', 'fish', 9, 2.6, 7.2, 3.2),
    res('peak', 'swordfish_spot', 'fish', -9.8, -10.1, -8.2, -9.6),
  ],
  vault: [],
};

export function resourcesFor(zone: SceneZone): WorldResource[] {
  return ZONE_RESOURCES[zone];
}

export function findResource(key: string): WorldResource | undefined {
  for (const list of Object.values(ZONE_RESOURCES)) {
    const r = list.find((x) => x.key === key);
    if (r) return r;
  }
  return undefined;
}

export function isResourceKey(key: string): boolean {
  return key.startsWith('res:');
}

/** Where monsters / bosses / PQ allies / the player stand by default. */
export const MONSTER_SLOTS: [number, number][] = [[0, -2.2], [-2.6, -1.2], [2.6, -1.2], [-1.4, -4.2], [1.6, -4.4]];
export const BOSS_SLOT: [number, number] = [0, -4.4];
export const ALLY_SLOTS: [number, number][] = [[-1.8, 2.7], [1.8, 2.7], [0, 3.8], [-3, 3.6]];
export const PLAYER_HOME: Vec2 = { x: 0, z: 2.4 };

// ------------------------------------------------------------------ v5 unified overworld

export {
  CHUNK_ORIGIN, CHUNK_SIZE, CORRIDORS, LODESTONES, OVERWORLD_ZONES, WORLD_BOUNDS, biomeWeightsAt, localToWorld, regionAt, worldToLocal,
} from './overworld.ts';

const toWorld = (zone: ZoneId, pts: Vec2[]) => pts.map((p) => localToWorld(zone, p));

/** True if `p` (local) lies inside the zone's play rectangle (ignoring water / blockers). */
function inNavBounds(nav: NavMap, p: Vec2) {
  return inBounds(nav, p);
}

/** A local blocker of `zone` covers the world point `p`. */
function blockedInRegion(zone: ZoneId, p: Vec2): boolean {
  const l = worldToLocal(zone, p);
  return navFor(zone).blockers.some((c) => Math.hypot(l.x - c.x, l.z - c.z) < c.r);
}

/**
 * Overworld walkability: inside a biome's play area (rivers only on their bridges, never in a blocker)
 * or on one of the open border roads. Everything else (the Farm / Peak ridge, border cliffs, the sea
 * of backdrop hills around the continent) is solid.
 */
export function isWorldWalkable(p: Vec2): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) return false;
  if (!inRect(WORLD_BOUNDS, p)) return false;
  const zone = regionAt(p);
  if (corridorAt(p)) return !blockedInRegion(zone, p);
  return isWalkable(navFor(zone), worldToLocal(zone, p));
}

const clampTo = (r: Rect, p: Vec2, m: number): Vec2 => ({ x: clamp(p.x, r.x0 + m, r.x1 - m), z: clamp(p.z, r.z0 + m, r.z1 - m) });

/** Nearest walkable overworld point to `p` (any biome play area or border road). */
export function clampToWorldWalkable(p: Vec2): Vec2 {
  const q: Vec2 = { x: Number.isFinite(p.x) ? p.x : 0, z: Number.isFinite(p.z) ? p.z : 0 };
  if (isWorldWalkable(q)) return q;
  const candidates: Vec2[] = [];
  for (const zone of OVERWORLD_ZONES) candidates.push(localToWorld(zone, clampToWalkable(navFor(zone), worldToLocal(zone, q))));
  for (const c of CORRIDORS) {
    const r = clampTo(c.rect, q, EDGE_MARGIN);
    if (isWorldWalkable(r)) candidates.push(r);
  }
  let best = candidates[0];
  let bestD = Infinity;
  for (const c of candidates) {
    const d = Math.hypot(c.x - q.x, c.z - q.z);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/** Which biome's play area / road a walkable world point belongs to for routing. */
function routeRegion(p: Vec2): ZoneId {
  return regionAt(p);
}

/**
 * Leg inside one biome from `a` to `b` (world points within its play area or on a road touching it).
 * Road points beyond the play rectangle are projected straight in (roads are open, so that hop is clear).
 */
function regionLeg(zone: ZoneId, a: Vec2, b: Vec2): Vec2[] {
  const road = corridorAt(a);
  if (road && road === corridorAt(b)) return [b];
  const nav = navFor(zone);
  const la = worldToLocal(zone, a);
  const lb = worldToLocal(zone, b);
  const out: Vec2[] = [];
  let ia = la;
  if (!inNavBounds(nav, la)) {
    ia = clampToWalkable(nav, la);
    out.push(ia);
  }
  out.push(...routeWalkable(nav, ia, inNavBounds(nav, lb) ? lb : clampToWalkable(nav, lb)));
  if (!inNavBounds(nav, lb)) out.push(lb);
  return toWorld(zone, out);
}

/**
 * Seamless cross-region tap-to-walk: waypoints from `from` to (the walkable point nearest) `to`,
 * excluding `from`. Within a biome this is the classic bridge-aware `findPath`; across biomes the route
 * follows the corridor chain (Farm → Peak walks round the ridge through Woods and Crypt), crossing
 * every river on its bridge and threading each archway.
 */
export function findWorldPath(from: Vec2, to: Vec2): Vec2[] {
  const start = clampToWorldWalkable(from);
  const target = clampToWorldWalkable(to);
  const route = regionRoute(routeRegion(start), routeRegion(target));
  const out: Vec2[] = [];
  let cur = start;
  for (let i = 0; i < route.length - 1; i++) {
    const c = corridorBetween(route[i], route[i + 1])!;
    const [nearEnd, farEnd] = c.from === route[i] ? c.ends : [c.ends[1], c.ends[0]];
    out.push(...regionLeg(route[i], cur, nearEnd));
    out.push(farEnd);
    cur = farEnd;
  }
  out.push(...regionLeg(route[route.length - 1], cur, target));
  return out.filter((p, i) => i === out.length - 1 || Math.hypot(p.x - (i ? out[i - 1].x : start.x), p.z - (i ? out[i - 1].z : start.z)) > 1e-3);
}

/** Walking-surface height anywhere in the overworld (arched bridge decks). */
export function worldSurfaceY(p: Vec2): number {
  const zone = regionAt(p);
  return surfaceY(navFor(zone), worldToLocal(zone, p));
}

/** True if the straight world segment a → b stays walkable (sampled every `step`). */
export function worldSegmentWalkable(a: Vec2, b: Vec2, step = 0.08): boolean {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.ceil(len / step));
  for (let i = 0; i <= n; i++) {
    if (!isWorldWalkable({ x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n })) return false;
  }
  return true;
}

// ---- world-space layout (every key is unique across the whole continent)

export interface WorldNpc extends ZoneNpc {
  zone: ZoneId;
}
export interface WorldPlaced<T> {
  zone: ZoneId;
  item: T;
  pos: Vec2;
}

/** All NPCs with world positions (Kael stands in both the Crypt and on the Peak). */
export function worldNpcs(): WorldNpc[] {
  return OVERWORLD_ZONES.flatMap((zone) =>
    ZONE_NPCS[zone].map((n) => ({
      ...n, zone, pos: localToWorld(zone, n.pos), prop: n.prop ? { ...n.prop, ...localToWorld(zone, n.prop) } : undefined,
    })),
  );
}

/** All resources with world positions & stand points (keys stay `res:<zone>:<node>`). */
export function worldResources(): (WorldResource & { zone: ZoneId })[] {
  return OVERWORLD_ZONES.flatMap((zone) =>
    ZONE_RESOURCES[zone].map((r) => {
      const w = localToWorld(zone, r);
      return { ...r, zone, x: w.x, z: w.z, stand: localToWorld(zone, r.stand) };
    }),
  );
}

/** World stand point of a resource key (any biome). */
export function worldResourceStand(key: string): Vec2 | null {
  const r = findResource(key);
  if (!r) return null;
  const zone = key.split(':')[1];
  return isOverworldZone(zone) ? localToWorld(zone, r.stand) : r.stand;
}

/** All smithing stations with world positions. */
export function worldStations(): WorldPlaced<SmithyStation>[] {
  return OVERWORLD_ZONES.flatMap((zone) => SMITHY_STATIONS[zone].map((s) => ({ zone, item: s, pos: localToWorld(zone, s.pos) })));
}

/** All archway gates with world positions. */
export function worldGates(): WorldPlaced<ZoneGate>[] {
  return OVERWORLD_ZONES.flatMap((zone) => gates[zone].map((g) => ({ zone, item: g, pos: localToWorld(zone, g.pos) })));
}

/** Monster / boss slot of a biome in world coordinates. */
export function worldSlot(zone: SceneZone, slot: [number, number]): Vec2 {
  return isOverworldZone(zone) ? localToWorld(zone, { x: slot[0], z: slot[1] }) : { x: slot[0], z: slot[1] };
}

/** Converts a zone-local point to world space (identity for the instanced vault). */
export function sceneToWorld(zone: SceneZone, p: Vec2): Vec2 {
  return isOverworldZone(zone) ? localToWorld(zone, p) : { x: p.x, z: p.z };
}

/** Lodestone (fast travel) target for a biome. */
export function lodestoneFor(zone: ZoneId): Vec2 {
  return { ...LODESTONES[zone] };
}
