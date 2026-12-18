/**
 * v5 unified overworld: coordinate system, biome blending, corridors and seamless cross-region pathing.
 */
import { describe, expect, it } from 'vitest';
import {
  BIOME_BLEND_BAND, CHUNK_ORIGIN, CHUNK_SIZE, CORRIDORS, LODESTONES, OVERWORLD_ZONES, RIDGE, WORLD_BOUNDS, biomeWeightsAt, chunkRect,
  corridorAt, localToWorld, regionAt, regionRoute, worldToLocal,
} from '../src/world/overworld.ts';
import {
  BOSS_SLOT, MONSTER_SLOTS, NAV_BOUNDS, clampToWorldWalkable, findWorldPath, isWorldWalkable, worldGates, worldNpcs, worldResources,
  worldSegmentWalkable, worldSlot, worldStations, worldSurfaceY, getGateSpawnPoint, type Vec2,
} from '../src/world/navigation.ts';
import { getMonster, ZONE_MAP, type ZoneId } from '../src/engine/monsters.ts';
import { prng } from '../src/world/props.ts';

/** Every leg of the path stays on walkable overworld ground (rivers only on bridges, no blockers / cliffs). */
function assertWorldPath(from: Vec2, path: Vec2[]) {
  let prev = from;
  for (const p of path) {
    expect(worldSegmentWalkable(prev, p), `${prev.x.toFixed(2)},${prev.z.toFixed(2)} → ${p.x.toFixed(2)},${p.z.toFixed(2)}`).toBe(true);
    prev = p;
  }
}

/** Regions visited along a path (sampled densely), collapsing repeats. */
function regionsAlong(from: Vec2, path: Vec2[]): ZoneId[] {
  const out: ZoneId[] = [regionAt(from)];
  let prev = from;
  for (const p of path) {
    const n = Math.ceil(Math.hypot(p.x - prev.x, p.z - prev.z) / 0.1);
    for (let i = 1; i <= n; i++) {
      const r = regionAt({ x: prev.x + ((p.x - prev.x) * i) / n, z: prev.z + ((p.z - prev.z) * i) / n });
      if (r !== out.at(-1)) out.push(r);
    }
    prev = p;
  }
  return out;
}

describe('2 × 2 overworld coordinate system', () => {
  it('lays the four 32 × 32 biome chunks out as a continuous continent', () => {
    expect(CHUNK_SIZE).toBe(32);
    expect(CHUNK_ORIGIN).toEqual({ farm: { x: -16, z: 16 }, woods: { x: 16, z: 16 }, crypt: { x: 16, z: -16 }, peak: { x: -16, z: -16 } });
    expect(chunkRect('farm')).toEqual({ x0: -32, z0: 0, x1: 0, z1: 32 });
    expect(chunkRect('woods')).toEqual({ x0: 0, z0: 0, x1: 32, z1: 32 });
    expect(chunkRect('crypt')).toEqual({ x0: 0, z0: -32, x1: 32, z1: 0 });
    expect(chunkRect('peak')).toEqual({ x0: -32, z0: -32, x1: 0, z1: 0 });
    expect(WORLD_BOUNDS).toEqual({ x0: -32, z0: -32, x1: 32, z1: 32 });
    // every zone's v1–v4 play area fits inside its chunk
    for (const z of OVERWORLD_ZONES) {
      const r = chunkRect(z);
      const a = localToWorld(z, { x: NAV_BOUNDS.x0, z: NAV_BOUNDS.z0 });
      const b = localToWorld(z, { x: NAV_BOUNDS.x1, z: NAV_BOUNDS.z1 });
      expect(a.x > r.x0 && a.z > r.z0 && b.x < r.x1 && b.z < r.z1, z).toBe(true);
    }
  });

  it('localToWorld / worldToLocal round-trip and regionAt finds the quadrant', () => {
    for (const z of OVERWORLD_ZONES) {
      const p = { x: 3.25, z: -7.5 };
      const w = localToWorld(z, p);
      expect(worldToLocal(z, w)).toEqual(p);
      expect(regionAt(w)).toBe(z);
      expect(regionAt(CHUNK_ORIGIN[z])).toBe(z);
    }
    expect(regionAt({ x: -0.01, z: 0.01 })).toBe('farm');
    expect(regionAt({ x: 0.01, z: 0.01 })).toBe('woods');
    expect(regionAt({ x: 0.01, z: -0.01 })).toBe('crypt');
    expect(regionAt({ x: -0.01, z: -0.01 })).toBe('peak');
  });

  it('corridors join Farm ↔ Woods ↔ Crypt ↔ Peak (~6 wide); the Farm / Peak ridge has none', () => {
    expect(CORRIDORS.map((c) => [c.from, c.to])).toEqual([['farm', 'woods'], ['woods', 'crypt'], ['crypt', 'peak']]);
    for (const c of CORRIDORS) {
      const w = Math.min(c.rect.x1 - c.rect.x0, c.rect.z1 - c.rect.z0);
      expect(w).toBeGreaterThanOrEqual(5);
      expect(regionAt(c.ends[0])).toBe(c.from);
      expect(regionAt(c.ends[1])).toBe(c.to);
      expect(worldSegmentWalkable(c.ends[0], c.ends[1])).toBe(true);
    }
    expect(corridorAt({ x: 0, z: 16 })?.id).toBe('farm_woods');
    expect(corridorAt({ x: 16, z: 0 })?.id).toBe('woods_crypt');
    expect(corridorAt({ x: 0, z: -16 })?.id).toBe('crypt_peak');
    // the ridge between the starter farm and Lv 32+ Ashen Peak is solid all along
    expect(RIDGE).toEqual({ x0: -32, x1: 0, z: 0 });
    for (let x = -31.5; x < 0; x += 0.5) for (const z of [-3.9, -2, 0, 2, 3.9]) expect(isWorldWalkable({ x, z }), `${x},${z}`).toBe(false);
    expect(regionRoute('farm', 'peak')).toEqual(['farm', 'woods', 'crypt', 'peak']);
    expect(regionRoute('crypt', 'farm')).toEqual(['crypt', 'woods', 'farm']);
  });

  it('lodestones are walkable, in their own region, and Home Teleport stands beside Banker Maren', () => {
    for (const z of OVERWORLD_ZONES) {
      expect(isWorldWalkable(LODESTONES[z]), z).toBe(true);
      expect(regionAt(LODESTONES[z])).toBe(z);
    }
    const maren = worldNpcs().find((n) => n.npcId === 'maren')!;
    expect(Math.hypot(LODESTONES.farm.x - maren.pos.x, LODESTONES.farm.z - maren.pos.z)).toBeLessThan(2);
  });
});

describe('biome blending', () => {
  it('weights always sum to 1 and are pure inside each chunk', () => {
    const r = prng(7);
    for (let i = 0; i < 500; i++) {
      const w = biomeWeightsAt({ x: (r() - 0.5) * 70, z: (r() - 0.5) * 70 });
      const sum = OVERWORLD_ZONES.reduce((s, z) => s + w[z], 0);
      expect(sum).toBeCloseTo(1, 10);
      for (const z of OVERWORLD_ZONES) expect(w[z]).toBeGreaterThanOrEqual(0);
    }
    for (const z of OVERWORLD_ZONES) expect(biomeWeightsAt(CHUNK_ORIGIN[z])[z]).toBe(1);
    expect(biomeWeightsAt({ x: Number.NaN, z: 1 })).toBeDefined();
  });

  it('transitions smoothly across a ~10-unit band at each border', () => {
    const half = BIOME_BLEND_BAND / 2;
    // Farm → Woods along the farm_woods road (z = 16)
    expect(biomeWeightsAt({ x: -half - 0.01, z: 16 }).farm).toBe(1);
    expect(biomeWeightsAt({ x: half + 0.01, z: 16 }).woods).toBe(1);
    expect(biomeWeightsAt({ x: 0, z: 16 })).toMatchObject({ farm: 0.5, woods: 0.5 });
    let prev = biomeWeightsAt({ x: -8, z: 16 }).woods;
    for (let x = -8; x <= 8; x += 0.1) {
      const w = biomeWeightsAt({ x, z: 16 }).woods;
      expect(w).toBeGreaterThanOrEqual(prev - 1e-12); // monotonic
      expect(w - prev).toBeLessThan(0.04); // no jumps
      prev = w;
    }
    // Woods → Crypt (x = 16) and Crypt → Peak (z = -16)
    expect(biomeWeightsAt({ x: 16, z: 0 })).toMatchObject({ woods: 0.5, crypt: 0.5 });
    expect(biomeWeightsAt({ x: 0, z: -16 })).toMatchObject({ crypt: 0.5, peak: 0.5 });
    // just south of the ridge the farm already glimpses Ashen Peak's glow
    expect(biomeWeightsAt({ x: -16, z: 3 }).peak).toBeGreaterThan(0);
  });
});

describe('seamless cross-region pathfinding', () => {
  it('walks Farm → Woods → Crypt → Peak across the open corridors with zero obstacle / river violations', () => {
    const tour: Vec2[] = [LODESTONES.farm, LODESTONES.woods, LODESTONES.crypt, LODESTONES.peak];
    for (let i = 0; i < tour.length - 1; i++) {
      const path = findWorldPath(tour[i], tour[i + 1]);
      assertWorldPath(tour[i], path);
      const end = path.at(-1)!;
      expect(Math.hypot(end.x - tour[i + 1].x, end.z - tour[i + 1].z)).toBeLessThan(1e-9);
      expect(regionsAlong(tour[i], path)).toEqual([OVERWORLD_ZONES[i], OVERWORLD_ZONES[i + 1]]);
    }
  });

  it('Farm → Peak routes round the ridge via Woods and Crypt (and back)', () => {
    const from = localToWorld('farm', { x: -6, z: -10 }); // farm's north edge, right under the ridge
    const to = localToWorld('peak', { x: -6, z: 10 }); // peak's south edge, just across it
    const path = findWorldPath(from, to);
    assertWorldPath(from, path);
    expect(regionsAlong(from, path)).toEqual(['farm', 'woods', 'crypt', 'peak']);
    // never steps across the ridge line
    let prev = from;
    for (const p of path) {
      if (prev.x < 0 && p.x < 0) expect(Math.sign(prev.z) === Math.sign(p.z) || Math.abs(prev.z) < 1e-9 || Math.abs(p.z) < 1e-9).toBe(true);
      prev = p;
    }
    const back = findWorldPath(to, from);
    assertWorldPath(to, back);
    expect(regionsAlong(to, back)).toEqual(['peak', 'crypt', 'woods', 'farm']);
  });

  it('crosses local rivers on their bridges along the way', () => {
    // farm south bank → woods north of its river: farm bridge not needed, woods bridge (x = -3 local) is
    const from = localToWorld('farm', { x: -6, z: 6 });
    const to = localToWorld('woods', { x: 6, z: -10 });
    const path = findWorldPath(from, to);
    assertWorldPath(from, path);
    const bridge = localToWorld('woods', { x: -3, z: -7.3 });
    expect(path.some((p) => Math.abs(p.x - bridge.x) < 0.01)).toBe(true);
  });

  it('every NPC, monster slot, resource stand, furnace, anvil, gate and lodestone is walkable and reachable', () => {
    const targets: [string, Vec2][] = [];
    for (const n of worldNpcs()) targets.push([`npc:${n.npcId}@${n.zone}`, n.pos]);
    for (const r of worldResources()) targets.push([`${r.key} stand`, r.stand]);
    for (const s of worldStations()) targets.push([`${s.item.key} stand`, localToWorld(s.zone, s.item.stand)]);
    for (const g of worldGates()) {
      targets.push([g.item.id, g.pos]);
      targets.push([`${g.item.id} spawn`, localToWorld(g.zone, getGateSpawnPoint(g.zone, g.item.id)!)]);
    }
    for (const z of OVERWORLD_ZONES) {
      targets.push([`lodestone ${z}`, LODESTONES[z]]);
      let mi = 0;
      for (const id of ZONE_MAP[z].monsters) {
        const slot = getMonster(id).boss ? BOSS_SLOT : MONSTER_SLOTS[mi++ % MONSTER_SLOTS.length];
        targets.push([`${z} ${id}`, worldSlot(z, slot)]);
      }
    }
    expect(targets.length).toBeGreaterThan(40);
    const home = LODESTONES.farm;
    for (const [label, p] of targets) {
      expect(isWorldWalkable(p), label).toBe(true);
      const path = findWorldPath(home, p);
      assertWorldPath(home, path);
      const end = path.at(-1) ?? home;
      expect(Math.hypot(end.x - p.x, end.z - p.z), label).toBeLessThan(1e-6);
    }
  });

  it('resource and NPC keys are unique across the whole continent', () => {
    const res = worldResources().map((r) => r.key);
    expect(new Set(res).size).toBe(res.length);
    const gates = worldGates().map((g) => g.item.id);
    expect(new Set(gates).size).toBe(gates.length);
  });

  it('clamps taps on cliffs, the ridge, rivers and outside the continent onto walkable ground', () => {
    for (const p of [{ x: -16, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 8.7 }, { x: 60, z: -60 }, { x: Number.NaN, z: 4 }, localToWorld('farm', { x: 0, z: -7.3 })]) {
      const q = clampToWorldWalkable(p);
      expect(isWorldWalkable(q), JSON.stringify(p)).toBe(true);
    }
    // a tap already on walkable ground is untouched
    expect(clampToWorldWalkable(LODESTONES.woods)).toEqual(LODESTONES.woods);
  });

  it('preserves valid taps inside the local edge margin in both directions', () => {
    const crypt = { x: 23.45, z: -12.88 };
    const peak = { x: -8.79, z: -4.16 };
    for (const [from, to] of [[crypt, peak], [peak, crypt]]) {
      expect(clampToWorldWalkable(to)).toEqual(to);
      const path = findWorldPath(from, to);
      assertWorldPath(from, path);
      expect(path.at(-1)!.x).toBeCloseTo(to.x, 10);
      expect(path.at(-1)!.z).toBeCloseTo(to.z, 10);
    }
  });

  it('fuzz: random taps anywhere produce clean paths between any two regions', () => {
    const r = prng(2024);
    for (let i = 0; i < 160; i++) {
      const a = clampToWorldWalkable({ x: (r() - 0.5) * 66, z: (r() - 0.5) * 66 });
      const b = { x: (r() - 0.5) * 66, z: (r() - 0.5) * 66 };
      const path = findWorldPath(a, b);
      assertWorldPath(a, path);
      const end = path.at(-1) ?? a;
      expect(isWorldWalkable(end)).toBe(true);
      const want = clampToWorldWalkable(b);
      expect(Math.hypot(end.x - want.x, end.z - want.z)).toBeLessThan(1e-9);
    }
  });

  it('bridges arch above the water everywhere in the overworld', () => {
    const deck = localToWorld('farm', { x: 3, z: -7.3 });
    expect(worldSurfaceY(deck)).toBeGreaterThan(0.1);
    expect(worldSurfaceY(LODESTONES.farm)).toBe(0);
  });
});
