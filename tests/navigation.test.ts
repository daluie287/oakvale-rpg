import { describe, expect, it } from 'vitest';
import {
  getZoneGates, gatePillars, getZoneNpcs, npcTalkPoint, GATE_PILLAR_OFFSET, GATE_PILLAR_RADIUS, getGateSpawnPoint, findTriggeredGate, ZONE_NPCS, GATE_TRIGGER_RADIUS,
  ALLY_SLOTS, BARRICADE_HALF, BOSS_SLOT, CRYPT_PILLARS, CRYPT_WALLS, EDGE_MARGIN, FARM_FENCE, MONSTER_SLOTS, NAV_BOUNDS, NAV_MAPS,
  PILLAR_RADIUS, PLAYER_HOME, WOODS_BARRICADES, ZONE_RESOURCES, clampToWalkable, segmentClear, wallFootprint, findPath, findResource, inWater, isResourceKey, isWalkable, navFor, onBridge, pathLength, riverSide,
  type NavMap, type SceneZone, type Vec2,
} from '../src/world/navigation.ts';
import { GATHER_NODES } from '../src/engine/skilling.ts';

const ZONES: SceneZone[] = ['farm', 'woods', 'crypt', 'peak', 'vault'];
const farm = navFor('farm');
const bridgeX = (nav: NavMap) => (nav.bridge!.x0 + nav.bridge!.x1) / 2;

/** Walk the path in small steps and assert every sample is walkable. */
function assertWalkablePath(nav: NavMap, from: Vec2, path: Vec2[]) {
  let prev = from;
  for (const p of path) {
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - prev.x, p.z - prev.z) / 0.05));
    for (let i = 1; i <= n; i++) {
      const q = { x: prev.x + ((p.x - prev.x) * i) / n, z: prev.z + ((p.z - prev.z) * i) / n };
      expect(isWalkable(nav, q), `(${q.x.toFixed(2)}, ${q.z.toFixed(2)}) walkable`).toBe(true);
    }
    prev = p;
  }
}

describe('walkable bounds', () => {
  it('uses the [-14, 14] x [-12, 12] play area', () => {
    expect(NAV_BOUNDS).toEqual({ x0: -14, z0: -12, x1: 14, z1: 12 });
  });

  it('clamps out-of-bounds taps inside the zone', () => {
    for (const zone of ZONES) {
      const nav = navFor(zone);
      const q = clampToWalkable(nav, { x: 100, z: 50 });
      expect(q.x).toBeCloseTo(14 - EDGE_MARGIN);
      expect(q.z).toBeCloseTo(12 - EDGE_MARGIN);
      expect(isWalkable(nav, q)).toBe(true);
      const r = clampToWalkable(nav, { x: -100, z: 3 });
      expect(r.x).toBeCloseTo(-14 + EDGE_MARGIN);
      expect(r.z).toBe(3);
    }
  });

  it('survives NaN / Infinity input', () => {
    const q = clampToWalkable(farm, { x: Number.NaN, z: Number.POSITIVE_INFINITY });
    expect(Number.isFinite(q.x) && Number.isFinite(q.z)).toBe(true);
    expect(isWalkable(farm, q)).toBe(true);
    expect(isWalkable(farm, { x: Number.NaN, z: 0 })).toBe(false);
  });

  it('leaves walkable taps untouched', () => {
    expect(clampToWalkable(farm, { x: 1.5, z: 4 })).toEqual({ x: 1.5, z: 4 });
  });
});

describe('river / water / lava obstacles', () => {
  it('every zone except the PQ vault has a river band with a bridge', () => {
    for (const zone of ['farm', 'woods', 'crypt', 'peak'] as const) {
      const nav = navFor(zone);
      expect(nav.water).not.toBeNull();
      expect(nav.bridge).not.toBeNull();
      expect(nav.bridge!.z0).toBeLessThan(nav.water!.z0);
      expect(nav.bridge!.z1).toBeGreaterThan(nav.water!.z1);
    }
    expect(NAV_MAPS.peak.water!.kind).toBe('lava');
    expect(NAV_MAPS.crypt.bridge!.kind).toBe('stone');
    expect(NAV_MAPS.peak.bridge!.kind).toBe('basalt');
    expect(NAV_MAPS.farm.bridge!.kind).toBe('wood');
    expect(NAV_MAPS.vault.water).toBeNull();
  });

  it('water is impassable but the bridge deck is walkable', () => {
    const w = farm.water!;
    const mid = (w.z0 + w.z1) / 2;
    expect(inWater(farm, { x: -6, z: mid })).toBe(true);
    expect(isWalkable(farm, { x: -6, z: mid })).toBe(false);
    expect(onBridge(farm, { x: bridgeX(farm), z: mid })).toBe(true);
    expect(isWalkable(farm, { x: bridgeX(farm), z: mid })).toBe(true);
  });

  it('clamps taps inside the water to the nearest bank edge', () => {
    const w = farm.water!;
    const nearSouth = clampToWalkable(farm, { x: -8, z: w.z1 - 0.2 });
    expect(nearSouth.x).toBe(-8);
    expect(nearSouth.z).toBeCloseTo(w.z1 + EDGE_MARGIN);
    const nearNorth = clampToWalkable(farm, { x: -8, z: w.z0 + 0.2 });
    expect(nearNorth.z).toBeCloseTo(w.z0 - EDGE_MARGIN);
    for (const q of [nearSouth, nearNorth]) expect(isWalkable(farm, q)).toBe(true);
  });

  it('snaps a water tap right beside the bridge onto the deck', () => {
    const w = farm.water!;
    const q = clampToWalkable(farm, { x: farm.bridge!.x1 + 0.1, z: (w.z0 + w.z1) / 2 });
    expect(onBridge(farm, q)).toBe(true);
    expect(isWalkable(farm, q)).toBe(true);
  });

  it('pushes taps inside buildings out to the edge', () => {
    for (const zone of ZONES) {
      const nav = navFor(zone);
      for (const c of nav.blockers) {
        const q = clampToWalkable(nav, { x: c.x + 0.1, z: c.z + 0.1 });
        expect(isWalkable(nav, q)).toBe(true);
        expect(Math.hypot(q.x - c.x, q.z - c.z)).toBeGreaterThanOrEqual(c.r);
      }
    }
  });

  it('riverSide classifies banks', () => {
    expect(riverSide(farm, { x: 0, z: 5 })).toBe(1);
    expect(riverSide(farm, { x: 0, z: -11 })).toBe(-1);
    expect(riverSide(farm, { x: bridgeX(farm), z: -7.3 })).toBe(0);
    expect(riverSide(navFor('vault'), { x: 0, z: -11 })).toBe(0);
  });
});

describe('findPath', () => {
  it('walks directly when both points are on the same side', () => {
    const from = { x: -5, z: 4 };
    const to = { x: 6, z: -3 };
    expect(findPath(farm, from, to)).toEqual([to]);
    const n1 = { x: -5, z: -10 };
    const n2 = { x: 5, z: -11 };
    expect(findPath(farm, n1, n2)).toEqual([n2]);
  });

  it('routes across the bridge when the target is on the other bank', () => {
    for (const zone of ['farm', 'woods', 'crypt', 'peak'] as const) {
      const nav = navFor(zone);
      const from = { x: -12, z: 4 };
      const to = { x: 12, z: -11 };
      const path = findPath(nav, from, to);
      const bx = bridgeX(nav);
      // passes over the bridge centre line, south end first, then north end, then the target
      const south = path.findIndex((p) => Math.abs(p.x - bx) < 1e-9 && p.z > nav.water!.z1);
      const north = path.findIndex((p) => Math.abs(p.x - bx) < 1e-9 && p.z < nav.water!.z0);
      expect(south).toBeGreaterThanOrEqual(0);
      expect(north).toBeGreaterThan(south);
      expect(path[path.length - 1]).toEqual(to);
      assertWalkablePath(nav, from, path);
    }
  });

  it('routes the other way (north to south) too', () => {
    const from = { x: 10, z: -10 };
    const to = { x: -8, z: 6 };
    const path = findPath(farm, from, to);
    expect(path.length).toBeGreaterThanOrEqual(3);
    expect(path[0].z).toBeLessThan(farm.water!.z0);
    expect(path[1].z).toBeGreaterThan(farm.water!.z1);
    assertWalkablePath(farm, from, path);
  });

  it('goes straight when the direct line already runs over the bridge', () => {
    const bx = bridgeX(farm);
    const from = { x: bx, z: 3 };
    const to = { x: bx + 0.2, z: -10 };
    expect(findPath(farm, from, to)).toEqual([to]);
  });

  it('crossing from the bridge deck heads to the correct bank', () => {
    const bx = bridgeX(farm);
    const from = { x: bx, z: -7.3 };
    const path = findPath(farm, from, { x: -10, z: 5 });
    assertWalkablePath(farm, from, path);
    expect(path[path.length - 1]).toEqual({ x: -10, z: 5 });
  });

  it('clamps a water tap on the far bank and still crosses the bridge', () => {
    const from = { x: 0, z: 4 };
    const path = findPath(farm, from, { x: -9, z: -7.0 });
    assertWalkablePath(farm, from, path);
    const end = path[path.length - 1];
    expect(isWalkable(farm, end)).toBe(true);
  });

  it('detours around buildings', () => {
    const nav = navFor('woods');
    const hut = nav.blockers[0];
    const from = { x: hut.x, z: hut.z + 4 };
    const to = { x: hut.x + 0.1, z: hut.z - 3.5 };
    const path = findPath(nav, from, to);
    expect(path.length).toBeGreaterThanOrEqual(2);
    expect(path[path.length - 1]).toEqual(to);
    assertWalkablePath(nav, from, path);
  });

  it('fuzz: every random path stays walkable and ends at a walkable point', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (const zone of ZONES) {
      const nav = navFor(zone);
      for (let i = 0; i < 150; i++) {
        const from = clampToWalkable(nav, { x: rnd() * 32 - 16, z: rnd() * 28 - 14 });
        const to = { x: rnd() * 32 - 16, z: rnd() * 28 - 14 };
        const path = findPath(nav, from, to);
        expect(path.length).toBeGreaterThan(0);
        assertWalkablePath(nav, from, path);
        expect(pathLength(from, path)).toBeLessThan(120);
      }
    }
  });
});

describe('zone layout', () => {
  it('every slot and resource stand point is walkable', () => {
    for (const zone of ZONES) {
      const nav = navFor(zone);
      for (const [x, z] of [...MONSTER_SLOTS, BOSS_SLOT, ...ALLY_SLOTS]) expect(isWalkable(nav, { x, z })).toBe(true);
      expect(isWalkable(nav, PLAYER_HOME)).toBe(true);
      for (const r of ZONE_RESOURCES[zone]) {
        expect(isWalkable(nav, r.stand), r.key).toBe(true);
        expect(Math.hypot(r.stand.x - r.x, r.stand.z - r.z)).toBeLessThan(2.2);
        expect(Object.hasOwn(GATHER_NODES, r.nodeId)).toBe(true);
        expect(GATHER_NODES[r.nodeId].skill).toBe(r.kind === 'tree' ? 'woodcutting' : r.kind === 'rock' ? 'mining' : 'fishing');
        expect(findResource(r.key)).toBe(r);
        expect(isResourceKey(r.key)).toBe(true);
      }
    }
  });

  it('places the spec\u2019d trees, ore rocks and fishing spots in each zone', () => {
    const ids = (z: SceneZone) => ZONE_RESOURCES[z].map((r) => r.nodeId).sort();
    expect(ids('farm')).toEqual(['copper_rock', 'iron_rock', 'oak', 'shrimp_spot', 'tree', 'trout_spot']);
    expect(ids('woods')).toEqual(['coal_rock', 'iron_rock', 'lobster_spot', 'oak', 'trout_spot', 'willow']);
    expect(ids('crypt')).toEqual(['coal_rock', 'maple', 'mithril_rock', 'willow']);
    expect(ids('peak')).toEqual(['adamantite_rock', 'lobster_spot', 'runite_rock', 'swordfish_spot']);
    expect(ids('vault')).toEqual([]);
  });

  it('each zone puts at least one resource across the river (bridge is needed)', () => {
    for (const zone of ['farm', 'woods', 'crypt', 'peak'] as const) {
      const nav = navFor(zone);
      expect(ZONE_RESOURCES[zone].some((r) => riverSide(nav, r.stand) === -1)).toBe(true);
    }
  });

  it('monster keys are never mistaken for resources', () => {
    expect(isResourceKey('farm-0-chicken')).toBe(false);
    expect(findResource('res:farm:nope')).toBeUndefined();
  });
});

/** Min distance from point p to segment a-b. */
function distToSegment(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}

/** Sample the walked polyline and return the closest approach to the scenery segment a-b. */
function closestApproach(from: Vec2, path: Vec2[], a: Vec2, b: Vec2) {
  let best = Infinity;
  let prev = from;
  for (const p of path) {
    const n = Math.max(1, Math.ceil(Math.hypot(p.x - prev.x, p.z - prev.z) / 0.02));
    for (let i = 0; i <= n; i++) {
      const q = { x: prev.x + ((p.x - prev.x) * i) / n, z: prev.z + ((p.z - prev.z) * i) / n };
      best = Math.min(best, distToSegment(q, a, b));
    }
    prev = p;
  }
  return best;
}

describe('solid scenery collision (regression: walking through fences / barricades / pillars)', () => {
  const [fx0, fz0, fx1, fz1] = FARM_FENCE;
  const fenceA = { x: fx0, z: fz0 };
  const fenceB = { x: fx1, z: fz1 };

  it('the farm fence (-7, 8.5)..(-3, 8.5) is solid along its whole length', () => {
    expect(FARM_FENCE).toEqual([-7, 8.5, -3, 8.5]);
    for (let x = -7; x <= -3; x += 0.25) expect(isWalkable(farm, { x, z: 8.5 }), `x=${x}`).toBe(false);
    expect(segmentClear(farm, { x: -5, z: 6.5 }, { x: -5, z: 10.5 })).toBe(false);
    // buildings stay first so zones.ts can place the cottage on them
    expect(farm.buildings).toEqual([{ x: -10.5, z: -10.1, r: 1.2 }]);
    expect(farm.blockers.slice(0, farm.buildings.length)).toEqual(farm.buildings);
  });

  it('paths across the farm fence route around its ends, never through it', () => {
    for (const x of [-6.6, -5, -3.4]) {
      const from = { x, z: 6.6 };
      const to = { x, z: 10.6 };
      const path = findPath(farm, from, to);
      expect(path.length, `x=${x}`).toBeGreaterThanOrEqual(2); // detour waypoint(s) + target
      expect(path[path.length - 1]).toEqual(to);
      assertWalkablePath(farm, from, path);
      expect(closestApproach(from, path, fenceA, fenceB)).toBeGreaterThan(0.3);
      // the detour passes beyond one of the fence ends
      expect(path.some((p) => p.x < fx0 || p.x > fx1)).toBe(true);
    }
  });

  it('woods barricades at (-12.2, 6) and (12.3, 5) block movement and are walked around', () => {
    const woods = navFor('woods');
    expect(WOODS_BARRICADES.map((b) => [b.x, b.z])).toEqual([[-12.2, 6], [12.3, 5]]);
    for (const b of WOODS_BARRICADES) {
      expect(isWalkable(woods, { x: b.x, z: b.z })).toBe(false);
      const ends = [-1, 1].map((s) => ({ x: b.x + s * Math.cos(b.ry) * BARRICADE_HALF, z: b.z - s * Math.sin(b.ry) * BARRICADE_HALF }));
      for (const e of ends) expect(isWalkable(woods, e)).toBe(false);
      // walk straight "through" it, from the inside of the zone to the edge behind it
      const side = Math.sign(b.x);
      const from = { x: b.x - side * 2, z: b.z };
      const to = { x: side * 13.6, z: b.z };
      const path = findPath(woods, from, to);
      expect(path[path.length - 1]).toEqual(to);
      assertWalkablePath(woods, from, path);
      expect(closestApproach(from, path, ends[0], ends[1])).toBeGreaterThan(0.3);
    }
  });

  it('crypt pillars are solid and paths go around them', () => {
    const crypt = navFor('crypt');
    expect(crypt.blockers.length).toBe(crypt.buildings.length + CRYPT_PILLARS.length + getZoneGates('crypt').length * 2);
    for (const p of CRYPT_PILLARS) {
      expect(isWalkable(crypt, { x: p.x, z: p.z })).toBe(false);
      const from = { x: p.x, z: p.z - 2 };
      const to = { x: p.x, z: p.z + 1.1 };
      const path = findPath(crypt, from, to);
      expect(path[path.length - 1]).toEqual(to);
      assertWalkablePath(crypt, from, path);
      expect(closestApproach(from, path, p, p)).toBeGreaterThanOrEqual(PILLAR_RADIUS);
    }
  });

  it('crypt ruined walls sit outside the walkable bounds (nothing to walk through)', () => {
    for (const [x, z, len, ry] of CRYPT_WALLS) {
      const dx = (Math.cos(ry) * len) / 2;
      const dz = (-Math.sin(ry) * len) / 2;
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const q = { x: x - dx + 2 * dx * t, z: z - dz + 2 * dz * t };
        // a 0.5 thick wall: even its inner face is outside the bounds
        const inner = { x: q.x - Math.sign(q.x) * 0.25 * Math.abs(Math.sin(ry)), z: q.z - Math.sign(q.z) * 0.25 * Math.abs(Math.cos(ry)) };
        expect(inner.x < NAV_BOUNDS.x0 || inner.x > NAV_BOUNDS.x1 || inner.z < NAV_BOUNDS.z0 || inner.z > NAV_BOUNDS.z1).toBe(true);
      }
    }
  });

  it('scenery keeps a >= 0.5 gap to the bounds and the river so pathing never gets boxed in', () => {
    for (const zone of ZONES) {
      const nav = navFor(zone);
      for (const c of nav.blockers) {
        expect(c.x - c.r - nav.bounds.x0).toBeGreaterThanOrEqual(0.5);
        expect(nav.bounds.x1 - (c.x + c.r)).toBeGreaterThanOrEqual(0.5);
        expect(c.z - c.r - nav.bounds.z0).toBeGreaterThanOrEqual(0.5);
        expect(nav.bounds.z1 - (c.z + c.r)).toBeGreaterThanOrEqual(0.5);
        if (nav.water) expect(Math.max(nav.water.z0 - (c.z + c.r), c.z - c.r - nav.water.z1)).toBeGreaterThanOrEqual(0.5);
      }
    }
  });

  it('wallFootprint chains overlap (no gaps between links)', () => {
    const chain = wallFootprint(0, 0, 4, 0, 0.4);
    for (let i = 1; i < chain.length; i++) expect(Math.hypot(chain[i].x - chain[i - 1].x, chain[i].z - chain[i - 1].z)).toBeLessThan(0.4 * 2 * 0.85);
    expect(chain[0]).toMatchObject({ x: 0, z: 0 });
    expect(chain.at(-1)).toMatchObject({ x: 4, z: 0 });
  });
});

describe('connected world', () => {
  it('links adjacent zones both ways with safe entrances', () => {
    expect(ZONES.map(z => getZoneGates(z).map(g => g.targetZone))).toEqual([
      ['woods'], ['farm', 'crypt'], ['woods', 'peak'], ['crypt'], [],
    ]);
    for (const zone of ZONES) {
      for (const gate of getZoneGates(zone)) {
        const back = getZoneGates(gate.targetZone).find(g => g.id === gate.spawnGateId);
        expect(back).toMatchObject({ targetZone: zone, spawnGateId: gate.id });
        expect(gate.id).toBe(`gate_${zone}_${gate.side}`);
        expect(isWalkable(navFor(zone), gate.pos)).toBe(true);
        expect(findTriggeredGate(zone, gate.pos, GATE_TRIGGER_RADIUS)).toBe(gate);
        expect(getGateSpawnPoint(zone, gate.id)).toEqual(gate.spawnPoint);
        expect(isWalkable(navFor(zone), gate.spawnPoint)).toBe(true);
        expect(segmentClear(navFor(zone), gate.pos, gate.spawnPoint)).toBe(true);
        expect(findTriggeredGate(zone, gate.spawnPoint)).toBeUndefined();
      }
    }
  });

  it('places every NPC on walkable ground outside gates', () => {
    expect(ZONES.map(z => ZONE_NPCS[z].map(n => n.npcId))).toEqual([
      ['rowan', 'borin', 'maren', 'master_thorne'], ['lyra'], ['kael'], ['kael'], [],
    ]);
    for (const zone of ZONES) {
      for (const { pos } of ZONE_NPCS[zone]) {
        expect(isWalkable(navFor(zone), pos)).toBe(true);
        expect(findTriggeredGate(zone, pos)).toBeUndefined();
      }
    }
  });

  it('gate archway pillars are solid but the gate opening and spawn points stay walkable', () => {
    for (const zone of ZONES) {
      const nav = navFor(zone);
      for (const gate of getZoneGates(zone)) {
        for (const p of gatePillars(gate)) expect(isWalkable(nav, p)).toBe(false);
        expect(gatePillars(gate).map((p) => Math.hypot(p.x - gate.pos.x, p.z - gate.pos.z))).toEqual([GATE_PILLAR_OFFSET, GATE_PILLAR_OFFSET]);
        expect(GATE_PILLAR_OFFSET - GATE_PILLAR_RADIUS).toBeGreaterThan(0.5);
        expect(isWalkable(nav, gate.pos)).toBe(true);
        expect(isWalkable(nav, gate.spawnPoint)).toBe(true);
        const path = findPath(nav, PLAYER_HOME, gate.pos);
        expect(path.at(-1)).toEqual(gate.pos);
        assertWalkablePath(nav, PLAYER_HOME, path);
      }
    }
  });

  it('getZoneNpcs mirrors ZONE_NPCS and talk points face the approaching hero', () => {
    for (const zone of ZONES) {
      expect(getZoneNpcs(zone)).toBe(ZONE_NPCS[zone]);
      for (const npc of getZoneNpcs(zone)) {
        const p = npcTalkPoint(npc, PLAYER_HOME);
        expect(Math.hypot(p.x - npc.pos.x, p.z - npc.pos.z)).toBeCloseTo(1.05);
        expect(Math.hypot(p.x - PLAYER_HOME.x, p.z - PLAYER_HOME.z)).toBeLessThan(Math.hypot(npc.pos.x - PLAYER_HOME.x, npc.pos.z - PLAYER_HOME.z) + 1e-9);
      }
    }
    const rowan = getZoneNpcs('farm')[0];
    expect(npcTalkPoint(rowan, rowan.pos)).toEqual({ x: rowan.pos.x, z: rowan.pos.z + 1.05 });
  });
});
