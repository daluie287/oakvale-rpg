/**
 * Procedural zone environments: textured terrain with a carved river channel, sky dome,
 * per-zone fog/lighting, props, and the interactive resource nodes (trees / ore / fishing).
 */
import * as THREE from 'three';
import { basic, box, cone, cyl, lmat, mat, mesh, sphere, torch } from './builders.ts';
import {
  CRYPT_PILLARS, CRYPT_WALLS, FARM_FENCE, GATE_PILLAR_OFFSET, WOODS_BARRICADES, getZoneGates, getZoneStations, navFor, resourcesFor, type SceneZone, type ZoneGate,
} from './navigation.ts';
import { CHUNK_HALF, CHUNK_SIZE, CORRIDORS, WORLD_BOUNDS, chunkRect, isOverworldZone, worldToLocal, type Corridor } from './overworld.ts';
import type { Rect } from './navigation.ts';
import {
  animateNode, anvilStation, bridge, buildNode, campfire, caster, instanced, type InstanceSpec, cottage, deadTree, fenceLine, furnace, goblinHut, layeredTree, mossyPillar, pathStrip, pineTree, prng,
  riverBand, skyDome, type NodeVisual, type SkyColors, type StationVisual,
} from './props.ts';
import { glowTexture, groundTexture, pathTexture, stoneTexture, waterTexture, type GroundPalette } from './textures.ts';

export type { SceneZone } from './navigation.ts';
export { animateNode };

export interface ZoneEnv {
  group: THREE.Group;
  sky: SkyColors;
  fog: { color: string; density: number };
  hemi: [string, string, number];
  sun: [string, number];
  /** Point lights that should flicker. */
  flickers: { light: THREE.PointLight; base: number }[];
  /** Objects that slowly spin (windmill blades). */
  spinners: THREE.Object3D[];
  /** Textures whose offset scrolls every frame (water ripples, lava). */
  scrollers: { tex: THREE.Texture; speed: [number, number] }[];
  /** Interactive resource nodes. */
  nodes: NodeVisual[];
  /** Backdrop trees whose canopies sway in the breeze. */
  swayers: THREE.Object3D[];
  /** Terrain mesh, raycast for tap-to-walk. */
  ground: THREE.Mesh;
  /** Physical zone gates (stone archways) — tap or walk into one to travel. */
  gates: GateVisual[];
  /** Smithing stations (furnace / anvil) — tap to walk over and open Smithing. */
  stations: StationVisual[];
  /** Owned geometries / materials to dispose when the zone is swapped. */
  owned: THREE.BufferGeometry[];
  ownedMats: THREE.Material[];
}

const GROUND_SIZE = 72;
const GROUND_SEGS = 144;

/**
 * Build mode. Standalone (vault / legacy single-zone scenes): a 72-unit terrain with its own sky dome.
 * Overworld chunk (v5): terrain exactly one 32 × 32 chunk whose shared edges are flattened so
 * neighbouring chunks meet without seams, rivers span the chunk, backdrop props stay inside it (clear of
 * the border roads) and the sky is shared (SceneManager blends one dome for the whole continent).
 */
let overworldBuild: { zone: SceneZone; roads: Rect[]; internal: { e: boolean; w: boolean; n: boolean; s: boolean } } | null = null;

/** Local rectangles of the border roads touching `zone`. */
function localRoads(zone: SceneZone): Rect[] {
  if (!isOverworldZone(zone)) return [];
  const cr = chunkRect(zone);
  return CORRIDORS.filter((c: Corridor) => c.from === zone || c.to === zone).map((c) => {
    const a = worldToLocal(zone, { x: Math.max(c.rect.x0, cr.x0), z: Math.max(c.rect.z0, cr.z0) });
    const b = worldToLocal(zone, { x: Math.min(c.rect.x1, cr.x1), z: Math.min(c.rect.z1, cr.z1) });
    return { x0: a.x, z0: a.z, x1: b.x, z1: b.z };
  });
}

const inLocal = (r: Rect, x: number, z: number, pad = 0) => x >= r.x0 - pad && x <= r.x1 + pad && z >= r.z0 - pad && z <= r.z1 + pad;

function newEnv(): ZoneEnv {
  return {
    group: new THREE.Group(),
    sky: { zenith: '#3a7ac8', horizon: '#b8d8e8', ground: '#4a6a3a' },
    fog: { color: '#b8d8e8', density: 0.02 },
    hemi: ['#fff', '#444', 1.5],
    sun: ['#fff', 2],
    flickers: [],
    spinners: [],
    scrollers: [],
    nodes: [],
    swayers: [],
    ground: new THREE.Mesh(),
    gates: [],
    stations: [],
    owned: [],
    ownedMats: [],
  };
}

/**
 * Textured terrain: flat inside the play area, rolling hills beyond it, a channel carved
 * under the river band, and subtle per-vertex tint variation (sandy near the banks).
 */
function addGround(env: ZoneEnv, zone: SceneZone, pal: GroundPalette, seed: number, hills = 1.4, bankTint = '#d8c8a0') {
  const ow = overworldBuild;
  const geo = ow ? new THREE.PlaneGeometry(CHUNK_SIZE, CHUNK_SIZE, 64, 64) : new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, GROUND_SEGS, GROUND_SEGS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nav = navFor(zone);
  const rand = prng(seed);
  const colors = new Float32Array(pos.count * 3);
  const sand = new THREE.Color(bankTint);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    // distance outside the play rectangle
    const ox = Math.max(0, Math.abs(x) - 14.5);
    const oz = Math.max(0, Math.abs(z) - 12.5);
    const out = Math.hypot(ox, oz);
    let y = out > 0 ? Math.min(1, out / 8) * hills * (0.6 + 0.4 * Math.sin(x * 0.35 + seed) * Math.cos(z * 0.3)) + (rand() - 0.5) * 0.25 * Math.min(1, out / 3) : 0;
    if (ow) {
      // Shared chunk edges (and the border roads) are flat at y = 0 so neighbouring chunks meet seamlessly;
      // the continent's outer rim keeps its hills.
      const fade = (d: number, internal: boolean) => (internal ? Math.max(0, Math.min(1, d / 2.5)) : 1);
      y *= Math.min(
        fade(CHUNK_HALF - x, ow.internal.e), fade(x + CHUNK_HALF, ow.internal.w),
        fade(CHUNK_HALF - z, ow.internal.s), fade(z + CHUNK_HALF, ow.internal.n),
      );
      if (ow.roads.some((r) => inLocal(r, x, z, 1))) y = 0;
    }
    const w = nav.water;
    let bank = 0;
    if (w) {
      if (z > w.z0 + 0.2 && z < w.z1 - 0.2) y = -0.5;
      const d = Math.min(Math.abs(z - w.z0), Math.abs(z - w.z1));
      bank = z > w.z0 - 1.2 && z < w.z1 + 1.2 ? Math.max(0, 1 - d / 1.4) : 0;
    }
    pos.setY(i, y);
    const k = 0.86 + rand() * 0.16;
    c.setRGB(k, k, k).lerp(sand, bank * 0.6);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial({ map: groundTexture(zone, pal, seed), vertexColors: true });
  const ground = new THREE.Mesh(geo, m);
  ground.receiveShadow = true;
  ground.userData.ground = true;
  env.group.add(ground);
  env.ground = ground;
  env.owned.push(geo);
  env.ownedMats.push(m);
}

function addRiver(env: ZoneEnv, zone: SceneZone) {
  const nav = navFor(zone);
  if (!nav.water) return;
  const r = riverBand(nav.water.kind, nav.water.z0, nav.water.z1, overworldBuild ? CHUNK_SIZE : GROUND_SIZE);
  env.group.add(r.group);
  env.owned.push(...r.owned);
  env.ownedMats.push(...r.ownedMats);
  env.scrollers.push({ tex: r.scroll, speed: nav.water.kind === 'lava' ? [0.025, 0.004] : [0.06, 0.012] });
  if (nav.bridge) {
    const b = nav.bridge;
    const br = bridge(b.kind, b.x0, b.x1, b.z0, b.z1);
    env.group.add(br);
  }
  if (nav.water.kind === 'lava') {
    const glow = new THREE.PointLight('#ff6a20', 7, 12, 1.2);
    glow.position.set(-6, 1.2, (nav.water.z0 + nav.water.z1) / 2);
    const glow2 = glow.clone();
    glow2.position.x = 8;
    env.group.add(glow, glow2);
    env.flickers.push({ light: glow, base: 7 }, { light: glow2, base: 7 });
  }
}

function addNodes(env: ZoneEnv, zone: SceneZone) {
  resourcesFor(zone).forEach((r, i) => {
    const { visual, ownedMats } = buildNode(r, i + 1);
    env.group.add(visual.root);
    env.nodes.push(visual);
    env.ownedMats.push(...ownedMats);
  });
}

function pointLight(env: ZoneEnv, color: string, intensity: number, x: number, y: number, z: number, flicker = true, dist = 9) {
  const l = new THREE.PointLight(color, intensity, dist, 1.2);
  l.position.set(x, y, z);
  env.group.add(l);
  if (flicker) env.flickers.push({ light: l, base: intensity });
  return l;
}

function place(g: THREE.Group, o: THREE.Object3D, x: number, z: number, ry = 0) {
  o.position.x = x;
  o.position.z = z;
  o.rotation.y = ry;
  g.add(o);
  return o;
}

/** Props scattered in a ring band outside the play area (backdrop). */
function scatterOutside(env: ZoneEnv, seed: number, count: number, make: (r: () => number) => THREE.Object3D, inner = 15.5, outer = 26) {
  const r = prng(seed);
  const ow = overworldBuild;
  if (ow) {
    // Overworld chunk: fill the border band between the play area and the chunk edge (natural cliffs /
    // hedges between biomes), never on a border road.
    const lim = CHUNK_HALF - 0.5;
    for (let i = 0; i < Math.ceil(count * 0.55); i++) {
      const x = (r() * 2 - 1) * lim;
      const z = (r() * 2 - 1) * lim;
      const ry = r() * Math.PI * 2;
      if (Math.abs(x) < 14.9 && Math.abs(z) < 12.9) continue;
      if (ow.roads.some((rd) => inLocal(rd, x, z, 1.2))) continue;
      place(env.group, make(r), x, z, ry);
    }
    return;
  }
  for (let i = 0; i < count; i++) {
    const a = r() * Math.PI * 2;
    // ellipse-ish band hugging the 28 x 24 rectangle
    const d = inner + r() * (outer - inner);
    const x = Math.cos(a) * d * 1.05;
    const z = Math.sin(a) * d * 0.92;
    if (Math.abs(x) < 14.6 && Math.abs(z) < 12.6) continue;
    place(env.group, make(r), x, z, r() * Math.PI * 2);
  }
}

/** Positions for small decor inside the play area, kept off the river and away from the centre. */
function scatterPoints(seed: number, count: number, zone: SceneZone): [number, number, () => number][] {
  const r = prng(seed);
  const nav = navFor(zone);
  const out: [number, number, () => number][] = [];
  for (let i = 0; i < count; i++) {
    const x = (r() - 0.5) * 27;
    const z = (r() - 0.5) * 23;
    if (Math.hypot(x, z - 0.5) < 4.5) continue;
    if (nav.water && z > nav.water.z0 - 0.6 && z < nav.water.z1 + 0.6) continue;
    out.push([x, z, r]);
  }
  return out;
}

/** Small decor inside the play area, kept off the river and away from the centre. */
function scatterInside(env: ZoneEnv, seed: number, count: number, make: (r: () => number) => THREE.Object3D, zone: SceneZone) {
  for (const [x, z, r] of scatterPoints(seed, count, zone)) place(env.group, make(r), x, z, r() * Math.PI * 2);
}

function swayTree(env: ZoneEnv, style: string, scale: number, seed: number) {
  const t = layeredTree(style, scale, seed);
  env.swayers.push(t.canopy);
  return t.root;
}

// ------------------------------------------------------------------ zones

function farm(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, {
    sky: { zenith: '#3f86d8', horizon: '#cfe6f2', ground: '#6a8a4a' },
    fog: { color: '#cfe6f2', density: 0.014 },
    hemi: ['#e8f4ff', '#5a7a3a', 1.35],
    sun: ['#fff0d0', 2.6],
  });
  addGround(env, 'farm', { base: '#5f9a3e', dark: '#4a8232', light: '#8cc25a', patch: '#8a6a42', blades: true }, 11, 1.6);
  addRiver(env, 'farm');
  const g = env.group;
  // dirt paths: home → bridge, and along the fields
  const dirt = pathTexture('dirt', '#a88a5a');
  for (const [x0, z0, x1, z1, w] of [[0, 9, 0.6, 2.5, 1.5], [0.6, 2.5, 3, -5.6, 1.6], [3, -9, 5, -12, 1.4], [-10, 5, 0.6, 2.5, 1.2]] as const) {
    const s = pathStrip(x0, z0, x1, z1, w, dirt);
    g.add(s.mesh);
    env.owned.push(s.geo);
  }
  // fences around the pasture edges (decor; never inside walk routes)
  g.add(fenceLine(-13.6, 11.6, 13.6, 11.6));
  g.add(fenceLine(-13.6, 11.6, -13.6, -4));
  g.add(fenceLine(13.6, 11.6, 13.6, 3.6)); // gap: the east road to Goblin Woods
  g.add(fenceLine(...FARM_FENCE)); // solid: has a nav collision footprint
  // cottage (matches the nav blocker) + glowing window light
  const nav = navFor('farm');
  const home = nav.buildings[0];
  place(g, cottage(), home.x, home.z, 0.35);
  pointLight(env, '#ffc060', 2.5, home.x + 0.7, 1.2, home.z + 1.4, false, 5);
  // campfire
  place(g, campfire(0.8), -4.2, 6.2);
  pointLight(env, '#ff9a40', 5, -4.2, 1.1, 6.2);
  // windmill backdrop
  const mill = new THREE.Group();
  mill.add(mesh(cyl(0.9, 1.3, 4.4, 10), lmat('#e0d4bc', stoneTexture(false)), 0, 2.2, 0));
  mill.add(mesh(cone(1.15, 1.4, 10), lmat('#8a3a2a', pathTexture('cobble', '#8a3a2a')), 0, 5.1, 0));
  const blades = new THREE.Group();
  blades.position.set(0, 3.9, 1.15);
  for (let i = 0; i < 4; i++) {
    const b = new THREE.Group();
    b.rotation.z = (i * Math.PI) / 2;
    b.add(mesh(box(0.1, 2.6, 0.05), mat('#5a3a22'), 0, 1.3, 0));
    b.add(mesh(box(0.55, 1.9, 0.02), mat('#efe4d0'), 0.32, 1.5, 0));
    blades.add(b);
  }
  blades.add(mesh(sphere(0.18, 8, 6), mat('#3a2a1a')));
  mill.add(blades);
  env.spinners.push(blades);
  // (inside the chunk's north-west corner in the overworld, overlooking the ridge)
  if (overworldBuild) place(g, mill, -14.4, -14.2, 0.5);
  else place(g, mill, 16.5, -15, -0.6);
  // hay bales
  for (const [x, z] of [[-11, 7], [-11.6, 8.3], [11.4, 7.2]] as const) {
    place(g, mesh(cyl(0.5, 0.5, 0.85, 12), lmat('#d8b860', pathTexture('dirt', '#d8b860')), 0, 0.5, 0).rotateZ(Math.PI / 2), x, z, x);
  }
  // backdrop trees + flowers
  scatterOutside(env, 7, 46, (r) => (r() > 0.35 ? swayTree(env, r() > 0.5 ? 'tree' : 'oak', 1.1 + r() * 0.6, Math.floor(r() * 99)) : pineTree(1 + r() * 0.5)));
  // wildflowers: one instanced draw call with per-instance colours
  const flowers = scatterPoints(13, 46, 'farm').map(([x, z, r]) => ({ x, y: 0.1, z, color: ['#f0e050', '#e05050', '#f8f8f8', '#c060e0'][Math.floor(r() * 4)] }));
  g.add(instanced(sphere(0.07, 6, 4), mat('#ffffff'), flowers));
  addNodes(env, 'farm');
  return env;
}


function woods(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, {
    sky: { zenith: '#141c3a', horizon: '#c87a5a', ground: '#1a2a18' },
    fog: { color: '#3a3a40', density: 0.03 },
    hemi: ['#a0b0c8', '#1a2a14', 1.0],
    sun: ['#ffb888', 1.5],
  });
  addGround(env, 'woods', { base: '#3a5a2a', dark: '#2a4220', light: '#5a7a3a', patch: '#5a4a30', blades: true }, 21, 2.2, '#8a7a5a');
  addRiver(env, 'woods');
  const g = env.group;
  scatterOutside(env, 3, 70, (r) => (r() > 0.3 ? pineTree(1.1 + r() * 0.8) : swayTree(env, 'oak', 1.1 + r() * 0.5, Math.floor(r() * 99))), 14.8, 25);
  // undergrowth tufts: one instanced draw call
  const tufts = scatterPoints(6, 22, 'woods').map(([x, z, r]) => ({ x, y: 0.2, z, s: (0.3 + r() * 0.2) / 0.4 }));
  g.add(instanced(sphere(0.4, 8, 6), lmat('#2f5a2a', undefined), tufts));
  // campfires
  for (const [x, z] of [[-5, 3.6], [5.4, -4.4]] as const) {
    place(g, campfire(1), x, z);
    pointLight(env, '#ff9a40', 7, x, 1.2, z);
  }
  // goblin huts on the nav blockers
  for (const b of navFor('woods').buildings) place(g, goblinHut(), b.x, b.z, b.x > 0 ? -1.2 : 1.2);
  // spiked barricades
  const barricade = () => {
    const b = new THREE.Group();
    const wood = lmat('#6a4a2a', pathTexture('dirt', '#6a4a2a'));
    for (const s of [-1, 1]) {
      const p = mesh(cyl(0.08, 0.08, 1.8, 6), wood, 0, 0.6, 0);
      p.rotation.z = s * 0.7;
      b.add(p);
    }
    b.add(mesh(cyl(0.07, 0.07, 2.2, 6), wood, 0, 0.6, 0).rotateZ(Math.PI / 2));
    for (const x of [-0.9, 0.9]) b.add(mesh(cone(0.08, 0.4, 5), wood, x, 1.1, 0));
    return b;
  };
  // spiked barricades (solid: nav collision footprints in navigation.ts)
  for (const b of WOODS_BARRICADES) place(g, barricade(), b.x, b.z, b.ry);
  addNodes(env, 'woods');
  return env;
}


function crypt(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, {
    sky: { zenith: '#05060f', horizon: '#4a4a6a', ground: '#14121a' },
    fog: { color: '#2e2c40', density: 0.04 },
    hemi: ['#8a90c0', '#141018', 0.85],
    sun: ['#b8c0ff', 1.0],
  });
  addGround(env, 'crypt', { base: '#4a4a46', dark: '#3a3a36', light: '#5e5e58', patch: '#3a4a30', blades: false }, 31, 1.0, '#5a5a5e');
  addRiver(env, 'crypt');
  const g = env.group;
  // flagstone courtyard in the arena
  const cobble = pathTexture('cobble', '#8a8890');
  const yard = pathStrip(0, 6.5, 0, -5.2, 9, cobble);
  g.add(yard.mesh);
  env.owned.push(yard.geo);
  // moon
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#dde4ff', fog: false, depthWrite: false }));
  moon.scale.set(9, 9, 1);
  moon.position.set(-24, 26, -50);
  env.ownedMats.push(moon.material);
  g.add(moon);
  // mossy pillars & ruined walls along the edges
  // (pillars have nav collision footprints; the walls stand just outside the walkable bounds)
  for (const p of CRYPT_PILLARS) place(g, mossyPillar(3.2, p.broken), p.x, p.z);
  const wallMat = lmat('#7a7880', stoneTexture(true));
  for (const [x, z, len, ry] of CRYPT_WALLS) {
    const w = new THREE.Group();
    w.add(mesh(box(len, 1.3, 0.5), wallMat, 0, 0.65, 0));
    w.add(mesh(box(len * 0.4, 0.5, 0.5), wallMat, -len * 0.2, 1.55, 0));
    place(g, w, x, z, ry);
  }
  // mausoleum (matches nav blocker)
  const b = navFor('crypt').buildings[0];
  const mau = caster(new THREE.Group());
  const st = lmat('#6a6872', stoneTexture(true));
  mau.add(mesh(box(2, 1.8, 1.8), st, 0, 0.9, 0));
  mau.add(mesh(cone(1.6, 0.9, 4), st, 0, 2.25, 0).rotateY(Math.PI / 4));
  mau.add(mesh(box(0.7, 1.2, 0.05), basic('#05030a'), 0, 0.6, 0.91));
  place(g, mau, b.x, b.z, -0.3);
  // eerie torches
  const torchSpots: [number, number, string][] = [[-5.5, 5.5, '#b060ff'], [5.5, 5.5, '#50ff90'], [-1.6, -5.6, '#50ff90'], [1.6, -5.6, '#b060ff']];
  for (const [x, z, c] of torchSpots) {
    place(g, torch(c), x, z);
    pointLight(env, c, 5, x, 1.8, z);
  }
  // tombstones + dead trees
  scatterInside(env, 17, 16, (r) => {
    const t = new THREE.Group();
    const h = 0.6 + r() * 0.4;
    const ts = lmat('#7a7882', stoneTexture(r() > 0.5));
    t.add(mesh(box(0.55, h, 0.14), ts, 0, h / 2, 0));
    if (r() > 0.5) t.add(mesh(cyl(0.275, 0.275, 0.14, 10), ts, 0, h, 0).rotateX(Math.PI / 2));
    else t.add(mesh(box(0.14, 0.5, 0.15), ts, 0, h + 0.1, 0), mesh(box(0.4, 0.12, 0.15), ts, 0, h + 0.15, 0));
    t.rotation.z = (r() - 0.5) * 0.25;
    return t;
  }, 'crypt');
  scatterOutside(env, 19, 30, (r) => deadTree(1.1 + r() * 0.6));
  // low drifting mist
  for (let i = 0; i < 14; i++) {
    const r = prng(40 + i);
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#8a80b0', transparent: true, opacity: 0.14, depthWrite: false }));
    m.scale.set(5 + r() * 4, 1.4, 1);
    m.position.set((r() - 0.5) * 26, 0.35, (r() - 0.5) * 22);
    m.userData.mist = r() * 10;
    env.ownedMats.push(m.material);
    g.add(m);
  }
  addNodes(env, 'crypt');
  return env;
}

function peak(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, {
    sky: { zenith: '#1a0604', horizon: '#c8401a', ground: '#200a04' },
    fog: { color: '#5a2010', density: 0.03 },
    hemi: ['#ffb080', '#200a04', 1.0],
    sun: ['#ff9a5a', 2.0],
  });
  addGround(env, 'peak', { base: '#2e2828', dark: '#1e1a1c', light: '#4a3e3a', patch: '#5a2a1a', blades: false }, 41, 3.2, '#3a3030');
  addRiver(env, 'peak');
  const g = env.group;
  // glowing cracks in the ash
  const lavaCrack = mat('#ff5a10', '#ff4a00', 1.4);
  const rand = prng(5);
  const cracks: InstanceSpec[] = [];
  for (let i = 0; i < 16; i++) {
    const x = (rand() - 0.5) * 26;
    const z = (rand() - 0.5) * 22;
    if (z > -9 && z < -5.6) continue;
    const len = 1.2 + rand() * 2;
    cracks.push({ x, y: 0.02, z, s: [1, 1, len], ry: rand() * Math.PI });
  }
  g.add(instanced(box(0.1, 0.03, 1), lavaCrack, cracks));
  // volcanic crags & obsidian spikes
  const basalt = lmat('#2e2628', stoneTexture(false));
  scatterOutside(env, 23, 40, (r) => {
    const s = new THREE.Group();
    const h = 2.5 + r() * 5;
    s.add(mesh(cone(0.8 + r() * 0.9, h, 7), basalt, 0, h / 2, 0));
    if (r() > 0.5) s.add(mesh(cone(0.5, h * 0.6, 6), basalt, 0.7, h * 0.3, 0.2));
    return s;
  }, 15, 26);
  const obsidian = new THREE.MeshStandardMaterial({ color: '#120c18', roughness: 0.15, metalness: 0.3 });
  env.ownedMats.push(obsidian);
  scatterInside(env, 25, 12, (r) => {
    const s = new THREE.Group();
    for (let k = 0; k < 3; k++) {
      const sp = mesh(cone(0.18 + r() * 0.12, 0.8 + r() * 0.9, 5), obsidian, (r() - 0.5) * 0.5, 0.4, (r() - 0.5) * 0.5);
      sp.rotation.set((r() - 0.5) * 0.5, 0, (r() - 0.5) * 0.5);
      s.add(sp);
    }
    return s;
  }, 'peak');
  // hot-spring pools (nav blockers) where lobster / swordfish gather
  const spring = waterTexture('#2a7a8a', '#5ac0c8', 'spring');
  env.scrollers.push({ tex: spring, speed: [0.03, 0.02] });
  for (const b of navFor('peak').buildings) {
    const pool = new THREE.Group();
    pool.add(mesh(cyl(b.r + 0.25, b.r + 0.35, 0.2, 18), lmat('#3a3234', stoneTexture(false)), 0, 0.02, 0));
    pool.add(mesh(cyl(b.r, b.r, 0.05, 18), lmat('#ffffff', spring, { emissive: '#1a4a5a', emissiveIntensity: 0.6 }), 0, 0.11, 0));
    place(g, pool, b.x, b.z);
    for (let k = 0; k < 3; k++) {
      const steam = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#e8e0e0', transparent: true, opacity: 0.18, depthWrite: false }));
      steam.scale.set(1.4, 1.4, 1);
      steam.position.set(b.x + (k - 1) * 0.5, 0.6 + k * 0.5, b.z);
      steam.userData.ember = k * 3;
      steam.userData.steam = true;
      env.ownedMats.push(steam.material);
      g.add(steam);
    }
  }
  // floating embers
  for (let i = 0; i < 22; i++) {
    const e = mesh(box(0.06, 0.06, 0.06), basic('#ffa040'), (rand() - 0.5) * 24, 0.5 + rand() * 4, (rand() - 0.5) * 22);
    e.userData.ember = rand() * 10;
    g.add(e);
  }
  addNodes(env, 'peak');
  return env;
}

function vault(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, {
    sky: { zenith: '#0a0604', horizon: '#6a4020', ground: '#1a1008' },
    fog: { color: '#2a1a0c', density: 0.035 },
    hemi: ['#ffd8a0', '#1a1008', 0.95],
    sun: ['#ffd090', 1.4],
  });
  addGround(env, 'vault', { base: '#5a4c3a', dark: '#4a3e30', light: '#6e5e48', patch: '#3e3326', blades: false }, 51, 0.6, '#5a4c3a');
  const g = env.group;
  const floor = pathStrip(0, 6.5, 0, -6.5, 13, pathTexture('cobble', '#8a7458'));
  g.add(floor.mesh);
  env.owned.push(floor.geo);
  // stone pillars + arches
  const stone = lmat('#7a6e60', stoneTexture(false));
  const arch = () => {
    const a = caster(new THREE.Group());
    a.add(mesh(cyl(0.36, 0.42, 3.4, 10), stone, -1.6, 1.7, 0), mesh(cyl(0.36, 0.42, 3.4, 10), stone, 1.6, 1.7, 0));
    a.add(mesh(box(4, 0.6, 0.8), stone, 0, 3.6, 0));
    a.add(mesh(box(1.2, 0.5, 0.82), mat('#d4a843', '#6a5010', 0.4), 0, 3.6, 0.01));
    return a;
  };
  for (let i = 0; i < 5; i++) {
    const ang = Math.PI + (i / 4) * Math.PI;
    place(g, arch(), Math.cos(ang) * 8.5, Math.sin(ang) * 8.5, -ang + Math.PI / 2);
  }
  const gold = new THREE.MeshStandardMaterial({ color: '#e8b838', metalness: 0.9, roughness: 0.3, emissive: '#6a4808', emissiveIntensity: 0.35 });
  env.ownedMats.push(gold);
  const goldPile = (s: number) => {
    const p = new THREE.Group();
    p.add(mesh(cone(0.9 * s, 0.7 * s, 12), gold, 0, 0.35 * s, 0));
    for (let i = 0; i < 8; i++) p.add(mesh(cyl(0.12, 0.12, 0.04, 10), gold, Math.cos(i) * s, 0.03, Math.sin(i * 1.7) * s));
    p.add(mesh(sphere(0.12, 8, 6), basic('#e03050'), 0.2 * s, 0.6 * s, 0.2 * s));
    return p;
  };
  for (const [x, z, s] of [[-5.5, -6.5, 1.2], [5.8, -6, 1], [-7.5, 0.5, 0.8], [7.5, 1, 0.9], [2.5, -8, 1.4]] as const) place(g, goldPile(s), x, z);
  const chest = () => {
    const c = new THREE.Group();
    const wood = lmat('#7a5028', pathTexture('dirt', '#6a4a2a'));
    c.add(mesh(box(0.9, 0.5, 0.6), wood, 0, 0.25, 0));
    c.add(mesh(cyl(0.3, 0.3, 0.9, 10, ), wood, 0, 0.5, 0).rotateZ(Math.PI / 2));
    c.add(mesh(box(0.15, 0.2, 0.05), gold, 0, 0.45, 0.31));
    return c;
  };
  place(g, chest(), -3.5, -6.5, 0.3);
  place(g, chest(), 3.8, -6.2, -0.4);
  const throne = caster(new THREE.Group());
  throne.add(mesh(box(1.6, 0.5, 1.2), stone, 0, 0.25, 0));
  throne.add(mesh(box(1.6, 2.6, 0.3), mat('#7a1a2a'), 0, 1.3, -0.55));
  throne.add(mesh(cone(0.2, 0.5, 6), gold, 0, 2.85, -0.55));
  place(g, throne, 0, -6.2);
  for (const [x, z] of [[-5, -3], [5, -3], [-5.5, 4.5], [5.5, 4.5]] as const) {
    place(g, torch('#ff9a30'), x, z);
    pointLight(env, '#ffa040', 6, x, 1.9, z);
  }
  return env;
}

/** A built zone gate: `root` is raycast for taps; the shimmer & lantern animate. */
export interface GateVisual {
  id: string;
  gate: ZoneGate;
  root: THREE.Group;
  shimmer: THREE.Mesh;
  lantern: THREE.Object3D;
  /** World height of the floating label anchor. */
  labelY: number;
}

const GATE_STONE: Record<SceneZone, string> = { farm: '#a49a88', woods: '#7e8478', crypt: '#6e6c78', peak: '#4a3e3c', vault: '#7a6e60' };
const GATE_GLOW: Record<SceneZone, string> = { farm: '#ffe6a0', woods: '#9cf0b0', crypt: '#b4a0ff', peak: '#ff9a5a', vault: '#ffd36a' };

/**
 * Sculpted stone archway: two stone pillars (the only shadow casters — they match the nav blockers),
 * a lintel with keystone, a hanging lantern, a soft portal shimmer filling the opening, and a wooden
 * signpost pointing through. Opening faces ±x (the hero walks east / west through it).
 */
function gateArch(zone: SceneZone, gate: ZoneGate, env: ZoneEnv): GateVisual {
  const root = new THREE.Group();
  root.position.set(gate.pos.x, 0, gate.pos.z);
  // Opening faces ±x for east / west gates; north / south archways turn a quarter so they span x.
  const ns = gate.side === 'north' || gate.side === 'south';
  if (ns) root.rotation.y = Math.PI / 2;
  root.userData.gateId = gate.id;
  const stone = lmat(GATE_STONE[zone], stoneTexture(zone !== 'peak'));
  const H = 2.9;
  for (const s of [-1, 1]) {
    const z = s * GATE_PILLAR_OFFSET;
    root.add(mesh(box(0.62, 0.28, 0.62), stone, 0, 0.14, z));
    root.add(caster(mesh(cyl(0.24, 0.29, H - 0.5, 10), stone, 0, 0.28 + (H - 0.5) / 2, z)));
    root.add(mesh(box(0.56, 0.22, 0.56), stone, 0, H - 0.1, z));
  }
  // lintel with a gentle arch (three blocks) and a keystone
  const span = GATE_PILLAR_OFFSET * 2 + 0.6;
  root.add(mesh(box(0.5, 0.34, span), stone, 0, H + 0.17, 0));
  for (const s of [-1, 1]) {
    const haunch = mesh(box(0.44, 0.26, 0.7), stone, 0, H - 0.18, s * (GATE_PILLAR_OFFSET - 0.42));
    haunch.rotation.x = s * 0.5;
    root.add(haunch);
  }
  root.add(mesh(box(0.56, 0.5, 0.42), lmat('#c8b890', stoneTexture(false)), 0, H + 0.28, 0));
  // hanging lantern
  const glow = GATE_GLOW[zone];
  const lantern = new THREE.Group();
  lantern.position.set(0, H - 0.05, 0);
  lantern.add(mesh(cyl(0.012, 0.012, 0.36, 4), mat('#2a2420'), 0, -0.18, 0));
  lantern.add(mesh(box(0.2, 0.26, 0.2), mat('#3a2a1a'), 0, -0.48, 0));
  lantern.add(mesh(sphere(0.08, 10, 8), basic(glow), 0, -0.48, 0));
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: glow, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
  env.ownedMats.push(halo.material);
  halo.scale.setScalar(0.9);
  halo.position.y = -0.48;
  lantern.add(halo);
  root.add(lantern);
  // portal shimmer filling the opening (own material: its opacity animates)
  const shimmerMat = new THREE.MeshBasicMaterial({
    color: glow, map: glowTexture(), transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  env.ownedMats.push(shimmerMat);
  const shimmerGeo = new THREE.PlaneGeometry(GATE_PILLAR_OFFSET * 2 - 0.4, H - 0.3);
  env.owned.push(shimmerGeo);
  const shimmer = new THREE.Mesh(shimmerGeo, shimmerMat);
  shimmer.position.set(0, (H - 0.3) / 2 + 0.05, 0);
  shimmer.rotation.y = Math.PI / 2;
  root.add(shimmer);
  // wooden signpost on the inward side, arrow pointing through the gate
  // local +x points out through east gates; with the quarter turn it points north (-z).
  const out = gate.side === 'east' || gate.side === 'north' ? 1 : -1;
  const sign = new THREE.Group();
  sign.position.set(-out * 1.0, 0, GATE_PILLAR_OFFSET + 0.75);
  const wood = mat('#7a5530');
  sign.add(mesh(box(0.1, 1.3, 0.1), wood, 0, 0.65, 0));
  const board = mesh(box(0.7, 0.22, 0.06), mat('#9a7040'), out * 0.2, 1.12, 0);
  sign.add(board);
  const tip = mesh(cone(0.13, 0.2, 4), mat('#9a7040'), out * 0.62, 1.12, 0);
  tip.rotation.z = -out * Math.PI / 2;
  sign.add(tip);
  root.add(sign);
  return { id: gate.id, gate, root, shimmer, lantern, labelY: H + 0.85 };
}

function addGates(zone: SceneZone, env: ZoneEnv) {
  for (const gate of getZoneGates(zone)) {
    const v = gateArch(zone, gate, env);
    env.group.add(v.root);
    env.gates.push(v);
  }
}

/** Blacksmith Borin's furnace & anvil (positions / footprints from navigation.ts). */
function addStations(zone: SceneZone, env: ZoneEnv) {
  for (const s of getZoneStations(zone)) {
    const built = s.kind === 'furnace' ? furnace() : anvilStation();
    const root = built.root;
    root.position.set(s.pos.x, 0, s.pos.z);
    // face the stand point so the ember mouth / anvil face the hero
    root.rotation.y = Math.atan2(s.stand.x - s.pos.x, s.stand.z - s.pos.z);
    root.userData.stationKey = s.key;
    root.traverse((o) => (o.userData.key = s.key));
    env.group.add(root);
    env.stations.push({ kind: s.kind, key: s.key, root, height: s.kind === 'furnace' ? 3.3 : 1.35, glow: built.glow });
  }
}

export interface BuildZoneOptions {
  /** v5: build as one 32 × 32 chunk of the unified overworld (no sky dome, seam-matched terrain). */
  overworld?: boolean;
}

export function buildZone(zone: SceneZone, opts: BuildZoneOptions = {}): ZoneEnv {
  const ow = !!opts.overworld && isOverworldZone(zone);
  if (ow) {
    const cr = chunkRect(zone);
    const w = WORLD_BOUNDS;
    overworldBuild = { zone, roads: localRoads(zone), internal: { e: cr.x1 < w.x1, w: cr.x0 > w.x0, n: cr.z0 > w.z0, s: cr.z1 < w.z1 } };
  }
  try {
    const env = (() => {
      switch (zone) {
        case 'farm':
          return farm();
        case 'woods':
          return woods();
        case 'crypt':
          return crypt();
        case 'peak':
          return peak();
        case 'vault':
          return vault();
      }
    })();
    addGates(zone, env);
    addStations(zone, env);
    if (!ow) {
      const sky = skyDome(env.sky);
      env.group.add(sky.mesh);
      env.owned.push(sky.geo);
      env.ownedMats.push(sky.mat);
    }
    applyShadows(env.group);
    return env;
  } finally {
    overworldBuild = null;
  }
}

/**
 * Shadows: every solid prop receives; only objects flagged with caster() (resource trees / rocks,
 * buildings, bridges, pillars) cast. Flat decals, glows, flames, water and instanced decor never cast.
 */
export function applyShadows(root: THREE.Object3D) {
  const walk = (o: THREE.Object3D, inherited: boolean) => {
    const flag = o.userData.castShadow;
    const cast = flag === undefined ? inherited : !!flag;
    const m = o as THREE.Mesh;
    if (m.isMesh && !o.userData.sky && !o.userData.ground && !o.userData.water) {
      const material = m.material as THREE.Material;
      const glow = material instanceof THREE.MeshBasicMaterial || material.transparent;
      m.castShadow = cast && !glow && !(m as THREE.InstancedMesh).isInstancedMesh;
      if (!glow) m.receiveShadow = true;
    }
    for (const c of o.children) walk(c, cast);
  };
  walk(root, false);
}

/** Number of meshes in the zone that cast shadows (kept small for phones; see tests). */
export function countShadowCasters(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.castShadow && o.visible) n++;
  });
  return n;
}

/** Per-frame zone animation (flicker, sway, scrolling water/lava, embers, mist, nodes). */
export function animateZone(env: ZoneEnv, t: number, dt: number, scrolled?: Set<THREE.Texture>) {
  for (const f of env.flickers) f.light.intensity = f.base * (0.78 + 0.14 * Math.sin(t * 13 + f.base) + 0.08 * Math.sin(t * 29));
  for (const s of env.spinners) s.rotation.z += dt * 0.6;
  for (const s of env.scrollers) {
    if (scrolled?.has(s.tex)) continue;
    scrolled?.add(s.tex);
    s.tex.offset.x = (s.tex.offset.x + dt * s.speed[0]) % 1;
    s.tex.offset.y = (s.tex.offset.y + dt * s.speed[1]) % 1;
  }
  env.swayers.forEach((c, i) => {
    c.rotation.z = Math.sin(t * 0.9 + i * 1.7) * 0.03;
    c.rotation.x = Math.sin(t * 0.7 + i) * 0.02;
  });
  env.nodes.forEach((n, i) => animateNode(n, t, dt, i));
  env.stations.forEach((st, i) => {
    for (const o of st.glow) o.scale.setScalar(1 + 0.06 * Math.sin(t * 7 + i * 2) + 0.04 * Math.sin(t * 17 + i));
  });
  env.gates.forEach((g, i) => {
    (g.shimmer.material as THREE.MeshBasicMaterial).opacity = 0.22 + 0.12 * Math.sin(t * 2.2 + i);
    g.shimmer.scale.y = 1 + 0.02 * Math.sin(t * 3.1 + i);
    g.lantern.rotation.z = Math.sin(t * 1.4 + i) * 0.08;
  });
  for (const o of env.group.children) {
    if (o.userData.flame) o.scale.y = 0.85 + 0.2 * Math.sin(t * 18 + o.id);
    else if (o.userData.ember !== undefined) {
      o.position.y += dt * (o.userData.steam ? 0.35 : 0.6);
      if (o.position.y > (o.userData.steam ? 2.4 : 5)) o.position.y = o.userData.steam ? 0.4 : 0.3;
    } else if (o.userData.mist !== undefined) {
      o.position.x += Math.sin(t * 0.2 + (o.userData.mist as number)) * dt * 0.25;
    }
    // flames nested one level down (campfires / torches)
    for (const c of o.children) if (c.userData.flame) c.scale.y = 0.85 + 0.2 * Math.sin(t * 18 + c.id);
  }
}

// ------------------------------------------------------------------ v5 overworld seams

export interface OverworldSeams {
  /** World-space group: border roads, the Farm / Peak ridge, border boulders and the outer apron. */
  group: THREE.Group;
  owned: THREE.BufferGeometry[];
  ownedMats: THREE.Material[];
  /** Ember glow sprites along the peak side of the ridge (pulsed by animateSeams). */
  glows: THREE.Object3D[];
}

const ROAD_LOOK: Record<Corridor['road'], { kind: 'dirt' | 'cobble'; tint: string }> = {
  cobble: { kind: 'cobble', tint: '#9a9080' },
  forest: { kind: 'dirt', tint: '#7a6a4a' },
  volcanic: { kind: 'cobble', tint: '#5a4440' },
};

/**
 * Everything that lives between the chunks of the unified overworld (world coordinates):
 * cobblestone / dirt / volcanic road strips across the three open corridors (so crossings have no
 * harsh seams), the dramatic impassable rocky ridge between Oakvale Farm and Ashen Peak (with a fiery
 * glow on its northern face), boulder lines along the other closed border segments and a dark terrain
 * apron under the continent's rim. Nothing here casts shadows (instanced) and none of it is walkable.
 */
export function buildOverworldSeams(): OverworldSeams {
  const group = new THREE.Group();
  const owned: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const glows: THREE.Object3D[] = [];
  // roads: each spans its corridor and runs a few units into both play areas
  for (const c of CORRIDORS) {
    const [a, b] = c.ends;
    const dx = Math.sign(b.x - a.x);
    const dz = Math.sign(b.z - a.z);
    const look = ROAD_LOOK[c.road];
    const s = pathStrip(a.x - dx * 3.5, a.z - dz * 3.5, b.x + dx * 3.5, b.z + dz * 3.5, 4.2, pathTexture(look.kind, look.tint));
    s.mesh.position.y = 0.02;
    s.mesh.userData.road = c.id;
    group.add(s.mesh);
    owned.push(s.geo);
  }
  const rand = prng(97);
  // Farm / Peak ridge: jagged crags along z = 0, x ∈ [-32, 0] (green-grey on the farm side, basalt north).
  const crags: InstanceSpec[] = [];
  for (let x = -31.4; x < -0.4; x += 1.15) {
    const h = 3.2 + rand() * 3.8;
    const w = 1.1 + rand() * 0.8;
    crags.push({ x: x + (rand() - 0.5) * 0.5, y: h / 2 - 0.2, z: (rand() - 0.5) * 1.6, s: [w, h, w], ry: rand() * Math.PI, color: rand() > 0.5 ? '#5a5652' : '#4a403e' });
    if (rand() > 0.35) crags.push({ x: x + 0.5, y: 0.6, z: 1.6 + rand() * 0.8, s: [0.9, 1.6, 0.9], ry: rand() * 3, color: '#6a6a5a' });
    if (rand() > 0.35) crags.push({ x: x + 0.3, y: 0.8, z: -1.6 - rand() * 0.8, s: [0.9, 2, 0.9], ry: rand() * 3, color: '#2e2628' });
  }
  const cragGeo = cone(1, 1, 6);
  const rockMat = lmat('#ffffff', stoneTexture(false)); // cached (disposed with the builders cache)
  group.add(instanced(cragGeo, rockMat, crags));
  // fiery glow on the ridge's Ashen Peak face (seen from the farm)
  for (let i = 0; i < 6; i++) {
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ff6a20', transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.scale.set(6, 3, 1);
    glow.position.set(-29 + i * 5.2, 2.2, -2.6);
    glow.userData.base = 0.45 + rand() * 0.2;
    ownedMats.push(glow.material);
    group.add(glow);
    glows.push(glow);
  }
  // boulder lines along the closed border segments (roads stay open)
  const boulders: InstanceSpec[] = [];
  const line = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.round(len / 1.4));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const s = 0.7 + rand() * 0.7;
      boulders.push({ x: x0 + (x1 - x0) * t + (rand() - 0.5) * 0.6, y: s * 0.35, z: z0 + (z1 - z0) * t + (rand() - 0.5) * 0.6, s: [s, s * (0.7 + rand() * 0.5), s], ry: rand() * 6 });
    }
  };
  line(0, 0.8, 0, 12.4); // farm | woods
  line(0, 19.6, 0, 31.4);
  line(0.8, 0, 12.4, 0); // woods | crypt
  line(19.6, 0, 31.4, 0);
  line(0, -31.4, 0, -19.6); // crypt | peak
  line(0, -12.4, 0, -0.8);
  const boulderGeo = new THREE.DodecahedronGeometry(0.75, 0);
  owned.push(boulderGeo);
  const boulderMat = lmat('#8a8478', stoneTexture(true));
  group.add(instanced(boulderGeo, boulderMat, boulders));
  // dark terrain apron below the continent's rim (fog swallows it)
  const apronGeo = new THREE.PlaneGeometry(WORLD_BOUNDS.x1 * 8, WORLD_BOUNDS.x1 * 8, 1, 1).rotateX(-Math.PI / 2);
  owned.push(apronGeo);
  const apronMat = new THREE.MeshLambertMaterial({ color: '#2e3428' });
  ownedMats.push(apronMat);
  const apron = new THREE.Mesh(apronGeo, apronMat);
  apron.position.y = -0.6;
  apron.userData.ground = true;
  group.add(apron);
  return { group, owned, ownedMats, glows };
}

/** Ridge ember glow pulse. */
export function animateSeams(seams: OverworldSeams, t: number) {
  seams.glows.forEach((g, i) => {
    ((g as THREE.Sprite).material as THREE.SpriteMaterial).opacity = (g.userData.base as number) * (0.8 + 0.2 * Math.sin(t * 1.7 + i * 1.3));
  });
}
