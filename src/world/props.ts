/**
 * Richer world props: layered swaying trees, metallic ore boulders, rippling fishing spots,
 * river channels with plank / stone bridges, sky domes, cottages, huts and campfires.
 * Shared geometry/materials go through the builders.ts caches; per-zone one-offs are tracked
 * in the zone's `owned` lists so they are disposed when the zone changes.
 */
import * as THREE from 'three';
import { GATHER_NODES } from '../engine/skilling.ts';
import { basic, box, cachedGeo, cone, cyl, flame, lmat, mat, mesh, sphere } from './builders.ts';
import type { BridgeKind, WaterKind, WorldResource } from './navigation.ts';
import { barkTexture, foliageTexture, glowTexture, lavaTexture, pathTexture, stoneTexture, waterTexture } from './textures.ts';

/** Seeded random for deterministic prop placement. */
export function prng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

// ------------------------------------------------------------------ shadows & instancing

/**
 * Opt an object (and its solid descendants) into casting shadows. Zone decor casts nothing by
 * default (see buildZone) — only key foreground objects are flagged, which keeps the shadow pass
 * to a few dozen draws on phones. A descendant can opt back out with `userData.castShadow = false`.
 */
export function caster<T extends THREE.Object3D>(o: T, on = true): T {
  o.userData.castShadow = on;
  return o;
}

export interface InstanceSpec {
  x: number;
  y?: number;
  z: number;
  ry?: number;
  /** Uniform scale or per-axis [x, y, z]. */
  s?: number | [number, number, number];
  color?: THREE.ColorRepresentation;
}

/** Many copies of one small decoration in a single draw call (flowers, tufts, pebbles, reeds…). */
export function instanced(geo: THREE.BufferGeometry, material: THREE.Material, items: InstanceSpec[]): THREE.InstancedMesh {
  const im = new THREE.InstancedMesh(geo, material, Math.max(1, items.length));
  im.count = items.length;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  items.forEach((it, i) => {
    dummy.position.set(it.x, it.y ?? 0, it.z);
    dummy.rotation.set(0, it.ry ?? 0, 0);
    const sc = it.s ?? 1;
    if (typeof sc === 'number') dummy.scale.setScalar(sc);
    else dummy.scale.set(sc[0], sc[1], sc[2]);
    dummy.updateMatrix();
    im.setMatrixAt(i, dummy.matrix);
    if (it.color !== undefined) im.setColorAt(i, col.set(it.color));
  });
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.computeBoundingSphere();
  im.userData.castShadow = false;
  return im;
}

const ico1 = (r: number) => cachedGeo(`I1:${r}`, () => new THREE.IcosahedronGeometry(r, 1));
const taper = (rt: number, rb: number, h: number, s = 9) =>
  cachedGeo(`T:${rt},${rb},${h},${s}`, () => new THREE.CylinderGeometry(rt, rb, h, s, 3).translate(0, h / 2, 0));

/** Boulder geometry: a lumpy, deterministic, smooth-shaded icosphere. */
function boulderGeo(r: number, seed: number) {
  return cachedGeo(`B:${r},${seed}`, () => {
    const g = new THREE.IcosahedronGeometry(r, 1);
    const pos = g.attributes.position as THREE.BufferAttribute;
    const rand = prng(seed + 11);
    const bumps = new Map<string, number>();
    for (let i = 0; i < pos.count; i++) {
      const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
      if (!bumps.has(k)) bumps.set(k, 0.78 + rand() * 0.38);
      const f = bumps.get(k)!;
      pos.setXYZ(i, pos.getX(i) * f, Math.max(-r * 0.35, pos.getY(i) * f * 0.8), pos.getZ(i) * f);
    }
    g.computeVertexNormals();
    return g;
  });
}

// ------------------------------------------------------------------ resource nodes

export interface NodeVisual {
  key: string;
  kind: WorldResource['kind'];
  root: THREE.Group;
  /** Part that shakes / bounces on a successful action. */
  shake: THREE.Object3D;
  /** Seconds since the last pulse (-1 = idle). */
  pulse: number;
  /** Fishing spot ripple rings & shimmer, animated each frame. */
  rings: THREE.Mesh[];
  shimmer?: THREE.Sprite;
  sparks?: THREE.Sprite;
  /** Picking radius (world units). */
  radius: number;
  /** Height for overhead labels. */
  height: number;
}

const TREE_STYLE: Record<string, { leaf: string[]; trunk: string; shape: 'round' | 'oak' | 'willow' | 'maple' }> = {
  tree: { leaf: ['#4f9a3a', '#3f8a32', '#5aa844'], trunk: '#7a5634', shape: 'round' },
  oak: { leaf: ['#3f7a2a', '#4a8a30', '#356a24'], trunk: '#6a4a2a', shape: 'oak' },
  willow: { leaf: ['#8a9a3a', '#7a8a32', '#9aa848'], trunk: '#6a5a3a', shape: 'willow' },
  maple: { leaf: ['#d8682a', '#c0502a', '#e8883a'], trunk: '#5a3a22', shape: 'maple' },
};

/** Stylized multi-layered tree: tapered bark trunk + stacked rounded canopies that sway. */
export function layeredTree(style: keyof typeof TREE_STYLE | string, scale = 1, seed = 1): { root: THREE.Group; canopy: THREE.Group } {
  const st = TREE_STYLE[style] ?? TREE_STYLE.tree;
  const root = new THREE.Group();
  const bark = lmat(st.trunk, barkTexture());
  const leaf = (i: number) => lmat(st.leaf[i % st.leaf.length], foliageTexture());
  const trunkH = st.shape === 'willow' ? 1.5 : st.shape === 'oak' ? 1.3 : 1.4;
  root.add(mesh(taper(0.13, 0.26, trunkH), bark));
  // root flare
  root.add(mesh(cone(0.36, 0.35, 9), bark, 0, 0.12, 0));
  const canopy = new THREE.Group();
  canopy.position.y = trunkH;
  root.add(canopy);
  const r = prng(seed);
  if (st.shape === 'oak') {
    // two branches + broad layered crown
    for (const s of [-1, 1]) {
      const b = mesh(taper(0.05, 0.09, 0.8), bark, s * 0.1, -0.2, 0);
      b.rotation.z = -s * 0.8;
      canopy.add(b);
    }
    const blobs: [number, number, number, number][] = [[0, 0.55, 0, 0.95], [0.6, 0.35, 0.2, 0.62], [-0.6, 0.4, -0.15, 0.66], [0.1, 0.35, -0.6, 0.6], [-0.1, 1.05, 0.1, 0.62]];
    blobs.forEach(([x, y, z, s], i) => canopy.add(mesh(ico1(s), leaf(i), x, y, z)));
  } else if (st.shape === 'willow') {
    canopy.add(mesh(ico1(0.85), leaf(0), 0, 0.45, 0));
    canopy.add(mesh(ico1(0.6), leaf(1), 0, 0.95, 0));
    // drooping fronds
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const fr = mesh(cone(0.22, 1.1 + r() * 0.3, 6), leaf(i + 1), Math.cos(a) * 0.72, -0.05, Math.sin(a) * 0.72);
      fr.rotation.x = Math.PI;
      canopy.add(fr);
    }
  } else if (st.shape === 'maple') {
    const layers: [number, number][] = [[0.95, 0.35], [0.78, 0.85], [0.5, 1.3]];
    layers.forEach(([s, y], i) => {
      const m = mesh(ico1(s), leaf(i), 0, y, 0);
      m.scale.y = 0.72;
      canopy.add(m);
    });
  } else {
    canopy.add(mesh(ico1(0.78), leaf(0), 0, 0.45, 0));
    canopy.add(mesh(ico1(0.55), leaf(1), 0.32, 0.25, 0.25));
    canopy.add(mesh(ico1(0.5), leaf(2), -0.3, 0.85, -0.12));
  }
  root.scale.setScalar(scale);
  return { root, canopy };
}

/** Backdrop conifer (layered cones). */
export function pineTree(scale = 1): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(taper(0.1, 0.18, 0.9), lmat('#5a3a22', barkTexture())));
  const leaf = lmat('#2a5a32', foliageTexture());
  const leaf2 = lmat('#1f4a2a', foliageTexture());
  g.add(mesh(cone(0.95, 1.3, 9), leaf2, 0, 1.25, 0));
  g.add(mesh(cone(0.75, 1.1, 9), leaf, 0, 1.85, 0));
  g.add(mesh(cone(0.48, 0.85, 9), leaf2, 0, 2.4, 0));
  g.scale.setScalar(scale);
  return g;
}

/** Gnarled dead tree for crypts. */
export function deadTree(scale = 1): THREE.Group {
  const g = new THREE.Group();
  const bark = lmat('#4a4038', barkTexture());
  g.add(mesh(taper(0.07, 0.18, 1.7), bark));
  const branches: [number, number, number][] = [[0.22, 1.25, -0.8], [-0.2, 1.05, 0.9], [0.05, 1.55, 0.35]];
  for (const [x, y, rz] of branches) {
    const b = mesh(taper(0.025, 0.06, 0.75), bark, x, y, 0);
    b.rotation.z = rz;
    g.add(b);
  }
  g.scale.setScalar(scale);
  return g;
}

const ORE_VEIN: Record<string, { color: string; metal: number; glow?: string; glowI?: number }> = {
  copper_rock: { color: '#d8823a', metal: 0.7 },
  iron_rock: { color: '#9a6a58', metal: 0.6 },
  coal_rock: { color: '#1a1a1e', metal: 0.2 },
  mithril_rock: { color: '#5a70c8', metal: 0.8, glow: '#3a50b0', glowI: 0.35 },
  adamantite_rock: { color: '#4aa862', metal: 0.8, glow: '#2a7a3a', glowI: 0.35 },
  runite_rock: { color: '#4ad0e0', metal: 0.7, glow: '#2ab8d8', glowI: 0.9 },
};

/** Stone boulder cluster with metallic coloured ore veins. */
export function oreBoulder(nodeId: string, seed = 1): { root: THREE.Group; body: THREE.Group } {
  const v = ORE_VEIN[nodeId] ?? ORE_VEIN.copper_rock;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const stone = lmat('#8a8680', stoneTexture(false));
  const stoneDark = lmat('#6e6a66', stoneTexture(false));
  // boulders cast shadows; the small vein crystals don't
  body.add(caster(mesh(boulderGeo(0.62, seed), stone, 0, 0.32, 0)));
  body.add(caster(mesh(boulderGeo(0.38, seed + 1), stoneDark, 0.55, 0.18, 0.2)));
  body.add(caster(mesh(boulderGeo(0.32, seed + 2), stone, -0.45, 0.14, 0.3)));
  const vein = new THREE.MeshStandardMaterial({
    color: v.color,
    metalness: v.metal,
    roughness: 0.35,
    emissive: v.glow ?? '#000000',
    emissiveIntensity: v.glow ? (v.glowI ?? 0.4) : 0,
  });
  const crystal = cachedGeo('ore-crystal', () => new THREE.OctahedronGeometry(0.13, 0));
  const r = prng(seed * 7 + 3);
  for (let i = 0; i < 9; i++) {
    const a = r() * Math.PI * 2;
    const h = 0.15 + r() * 0.5;
    const rr = 0.42 + r() * 0.18 - h * 0.25;
    const c = mesh(crystal, vein, Math.cos(a) * rr, 0.2 + h, Math.sin(a) * rr);
    c.scale.set(0.8 + r() * 0.8, 0.6 + r() * 0.6, 0.5 + r() * 0.5);
    c.rotation.set(r() * 3, r() * 3, r() * 3);
    body.add(c);
  }
  root.userData.ownedMats = [vein];
  return { root, body };
}

/** Rippling rings + bobbing shimmer on the water. */
export function fishingSpot(): { root: THREE.Group; rings: THREE.Mesh[]; shimmer: THREE.Sprite } {
  const root = new THREE.Group();
  const ringGeo = cachedGeo('fish-ring', () => new THREE.RingGeometry(0.34, 0.42, 28).rotateX(-Math.PI / 2));
  const rings: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i++) {
    const m = new THREE.MeshBasicMaterial({ color: '#e8f6ff', transparent: true, opacity: 0.6, depthWrite: false });
    const ring = new THREE.Mesh(ringGeo, m);
    ring.position.y = 0.04;
    ring.userData.phase = i / 3;
    rings.push(ring);
    root.add(ring);
  }
  const shimmer = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glowTexture(), color: '#bfe8ff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  shimmer.scale.set(0.9, 0.9, 1);
  shimmer.position.y = 0.25;
  root.add(shimmer);
  // a little bobbing fin so the spot reads as "fish here"
  const fin = mesh(cone(0.06, 0.18, 5), mat('#5a6a80'), 0.15, 0.08, 0.05);
  fin.userData.fin = true;
  root.add(fin);
  return { root, rings, shimmer };
}

/** Builds the interactive visual for a world resource, tagged for picking with userData.key. */
export function buildNode(r: WorldResource, seed: number): { visual: NodeVisual; ownedMats: THREE.Material[] } {
  const ownedMats: THREE.Material[] = [];
  let visual: NodeVisual;
  if (r.kind === 'tree') {
    const t = layeredTree(r.nodeId, r.nodeId === 'tree' ? 1.0 : 1.15, seed);
    caster(t.root);
    visual = { key: r.key, kind: 'tree', root: t.root, shake: t.canopy, pulse: -1, rings: [], radius: 1.0, height: 3.2 };
  } else if (r.kind === 'rock') {
    const b = oreBoulder(r.nodeId, seed);
    ownedMats.push(...(b.root.userData.ownedMats as THREE.Material[]));
    const sparks = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowTexture(), color: ORE_VEIN[r.nodeId]?.color ?? '#ffd080', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    sparks.scale.set(1.2, 1.2, 1);
    sparks.position.y = 0.7;
    b.root.add(sparks);
    ownedMats.push(sparks.material);
    visual = { key: r.key, kind: 'rock', root: b.root, shake: b.body, pulse: -1, rings: [], radius: 0.9, height: 1.5, sparks };
  } else {
    const f = fishingSpot();
    ownedMats.push(...f.rings.map((x) => x.material as THREE.Material), f.shimmer.material);
    visual = { key: r.key, kind: 'fish', root: f.root, shake: f.root, pulse: -1, rings: f.rings, shimmer: f.shimmer, radius: 0.9, height: 0.9 };
  }
  visual.root.position.set(r.x, 0, r.z);
  visual.root.userData.key = r.key;
  visual.root.traverse((o) => (o.userData.key = r.key));
  // Hover label lookup
  visual.root.userData.label = GATHER_NODES[r.nodeId]?.name ?? r.nodeId;
  return { visual, ownedMats };
}

/** Per-frame animation for a resource node (sway, ripples, pulses). */
export function animateNode(n: NodeVisual, t: number, dt: number, idx: number) {
  if (n.kind === 'tree') {
    n.shake.rotation.z = Math.sin(t * 1.1 + idx) * 0.035;
    n.shake.rotation.x = Math.sin(t * 0.8 + idx * 2) * 0.025;
  } else if (n.kind === 'fish') {
    for (const ring of n.rings) {
      const p = (t * 0.45 + (ring.userData.phase as number)) % 1;
      ring.scale.setScalar(0.6 + p * 1.6);
      (ring.material as THREE.MeshBasicMaterial).opacity = 0.65 * (1 - p);
    }
    if (n.shimmer) {
      n.shimmer.position.y = 0.22 + Math.sin(t * 3 + idx) * 0.06;
      (n.shimmer.material as THREE.SpriteMaterial).opacity = 0.5 + Math.sin(t * 5 + idx) * 0.25;
    }
    n.root.children.forEach((c) => {
      if (c.userData.fin) {
        c.position.y = 0.04 + Math.max(0, Math.sin(t * 2.2 + idx)) * 0.1;
        c.rotation.y = t * 1.5;
      }
    });
  }
  if (n.pulse >= 0) {
    n.pulse += dt;
    const p = n.pulse / 0.45;
    if (p >= 1) {
      n.pulse = -1;
      n.shake.scale.setScalar(1);
      if (n.kind === 'tree') n.shake.position.x = 0;
      if (n.sparks) (n.sparks.material as THREE.SpriteMaterial).opacity = 0;
      if (n.shimmer) n.shimmer.scale.set(0.9, 0.9, 1);
    } else {
      const k = Math.sin(p * Math.PI);
      if (n.kind === 'tree') n.shake.position.x = Math.sin(p * Math.PI * 6) * 0.08 * (1 - p);
      else if (n.kind === 'rock') {
        n.shake.scale.set(1 + k * 0.04, 1 - k * 0.05, 1 + k * 0.04);
        if (n.sparks) {
          (n.sparks.material as THREE.SpriteMaterial).opacity = k;
          n.sparks.scale.setScalar(0.8 + p * 1.2);
        }
      } else if (n.shimmer) n.shimmer.scale.set(0.9 + k * 1.4, 0.9 + k * 1.4, 1);
    }
  }
}

// ------------------------------------------------------------------ river & bridge

export interface RiverResult {
  group: THREE.Group;
  /** Texture to scroll each frame (water ripples or lava). */
  scroll: THREE.Texture;
  owned: THREE.BufferGeometry[];
  ownedMats: THREE.Material[];
}

/** Shimmering water / canal / glowing lava band with sandy (or ashen) banks. */
export function riverBand(kind: WaterKind, z0: number, z1: number, width = 60): RiverResult {
  const group = new THREE.Group();
  const owned: THREE.BufferGeometry[] = [];
  const ownedMats: THREE.Material[] = [];
  const depth = z1 - z0;
  const geo = new THREE.PlaneGeometry(width, depth + 0.6, 1, 1).rotateX(-Math.PI / 2);
  owned.push(geo);
  let tex: THREE.Texture;
  let m: THREE.Material;
  if (kind === 'lava') {
    tex = lavaTexture();
    m = new THREE.MeshLambertMaterial({ color: '#ffffff', map: tex, emissive: '#ff6a10', emissiveMap: tex, emissiveIntensity: 1.1 });
  } else {
    tex = kind === 'canal' ? waterTexture('#1a2a3a', '#2e4a5e', 'canal') : waterTexture('#2a6aa8', '#4a9ad0', 'river');
    m = new THREE.MeshLambertMaterial({ color: '#ffffff', map: tex, transparent: true, opacity: kind === 'canal' ? 0.92 : 0.86, emissive: kind === 'canal' ? '#0a1a2a' : '#0a2a4a', emissiveIntensity: 0.4 });
  }
  ownedMats.push(m);
  const water = new THREE.Mesh(geo, m);
  water.position.set(0, -0.12, (z0 + z1) / 2);
  water.receiveShadow = kind !== 'lava';
  water.userData.water = true;
  group.add(water);
  // banks
  const bankTex = pathTexture('dirt', kind === 'lava' ? '#3a3230' : kind === 'canal' ? '#5a5a5e' : '#c8b088');
  const bankMat = lmat('#ffffff', bankTex);
  const bankGeo = cachedGeo(`bank:${width}`, () => new THREE.PlaneGeometry(width, 0.9, 1, 1).rotateX(-Math.PI / 2));
  for (const [z, dz] of [[z0, -0.35], [z1, 0.35]] as const) {
    const b = new THREE.Mesh(bankGeo, bankMat);
    b.position.set(0, 0.012, z + dz);
    b.receiveShadow = true;
    group.add(b);
  }
  // bank stones (stone-lined canal / scattered pebbles)
  const r = prng(Math.round(z0 * 100) + (kind === 'lava' ? 7 : 3));
  const stoneMat = lmat(kind === 'lava' ? '#2a2426' : '#8a8478', stoneTexture(kind === 'canal'));
  // (instanced: 3 boulder shapes x scale variation, no shadows — tiny background detail)
  const pebbles: InstanceSpec[][] = [[], [], []];
  for (let i = 0; i < 46; i++) {
    const x = (r() - 0.5) * (width - 4);
    const z = r() > 0.5 ? z0 - 0.05 + (r() - 0.5) * 0.3 : z1 + 0.05 + (r() - 0.5) * 0.3;
    pebbles[i % 3].push({ x, y: 0.04, z, ry: i, s: (0.14 + r() * 0.16) / 0.2 });
  }
  pebbles.forEach((list, v) => group.add(instanced(boulderGeo(0.2, v), stoneMat, list)));
  if (kind === 'water') {
    // reeds (one instanced draw; unit-height stalks scaled per reed)
    const reeds: InstanceSpec[] = [];
    for (let i = 0; i < 26; i++) {
      const x = (r() - 0.5) * (width - 6);
      const z = r() > 0.5 ? z0 - 0.3 : z1 + 0.3;
      const h = 0.5 + r() * 0.4;
      reeds.push({ x, y: h / 2, z, s: [1, h, 1] });
    }
    group.add(instanced(cyl(0.015, 0.025, 1, 4), mat('#4a6a2a'), reeds));
  }
  return { group, scroll: tex, owned, ownedMats };
}

/** Wooden plank bridge with side posts, or an arched stone / basalt bridge. */
export function bridge(kind: BridgeKind, x0: number, x1: number, z0: number, z1: number): THREE.Group {
  const g = caster(new THREE.Group());
  const w = x1 - x0;
  const len = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  g.position.set(cx, 0, cz);
  const arch = (z: number) => 0.18 * Math.cos(((z / len) * Math.PI) / 1.05);
  if (kind === 'wood') {
    const plank = lmat('#9a7046', barkTexture());
    const dark = lmat('#6a4a2a', barkTexture());
    const n = Math.round(len / 0.34);
    for (let i = 0; i < n; i++) {
      const z = -len / 2 + (i + 0.5) * (len / n);
      const p = mesh(box(w, 0.08, len / n - 0.04), i % 3 ? plank : dark, 0, 0.06 + arch(z), z);
      p.rotation.z = (i % 2 ? 1 : -1) * 0.01;
      g.add(p);
    }
    // stringers under the deck
    for (const sx of [-w / 2 + 0.2, w / 2 - 0.2]) g.add(mesh(box(0.14, 0.14, len), dark, sx, -0.04, 0));
    // posts + rails
    for (const sx of [-w / 2, w / 2]) {
      for (const z of [-len / 2, 0, len / 2]) g.add(mesh(cyl(0.06, 0.07, 0.9, 7), dark, sx, 0.4 + arch(z), z));
      g.add(mesh(box(0.07, 0.07, len), plank, sx, 0.78 + 0.12, 0));
    }
  } else {
    const tint = kind === 'stone' ? '#9a968e' : '#3a3234';
    const st = lmat(tint, stoneTexture(kind === 'stone'));
    const n = 8;
    for (let i = 0; i < n; i++) {
      const z = -len / 2 + (i + 0.5) * (len / n);
      g.add(mesh(box(w, 0.22, len / n + 0.02), st, 0, 0.02 + arch(z), z));
    }
    // arch underneath + parapets
    const archMesh = mesh(cyl(len / 2, len / 2, w * 0.9, 14, ), st, 0, -len / 2 + 0.05, 0);
    archMesh.rotation.z = Math.PI / 2;
    archMesh.scale.set(1, 1, 1);
    g.add(archMesh);
    for (const sx of [-w / 2 + 0.1, w / 2 - 0.1]) {
      for (let i = 0; i < n; i++) {
        const z = -len / 2 + (i + 0.5) * (len / n);
        g.add(mesh(box(0.2, 0.45, len / n - 0.04), st, sx, 0.33 + arch(z), z));
      }
    }
    if (kind === 'basalt') {
      // glowing seams on the basalt deck
      g.add(mesh(box(0.05, 0.03, len), basic('#ff7a20'), -w / 4, 0.14 + arch(0), 0));
      g.add(mesh(box(0.05, 0.03, len), basic('#ff7a20'), w / 4, 0.14 + arch(0), 0));
    }
  }
  return g;
}

// ------------------------------------------------------------------ sky

export interface SkyColors {
  zenith: string;
  horizon: string;
  ground: string;
}

/** Large inverted sphere with a smooth zenith → horizon → ground vertex gradient (unfogged). */
export function skyDome(c: SkyColors, radius = 90): { mesh: THREE.Mesh; geo: THREE.BufferGeometry; mat: THREE.Material } {
  const geo = new THREE.SphereGeometry(radius, 32, 16);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3));
  paintSkyDome(geo, new THREE.Color(c.zenith), new THREE.Color(c.horizon), new THREE.Color(c.ground));
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
  const sky = new THREE.Mesh(geo, m);
  sky.renderOrder = -1;
  sky.userData.sky = true;
  return { mesh: sky, geo, mat: m };
}

/** (Re)paints a sky dome's vertex gradient: ground → horizon → zenith (v5 biome blending repaints it). */
export function paintSkyDome(geo: THREE.BufferGeometry, zen: THREE.Color, hor: THREE.Color, gnd: THREE.Color) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = geo.attributes.color as THREE.BufferAttribute;
  const radius = (geo as THREE.SphereGeometry).parameters?.radius ?? 90;
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / radius;
    if (y >= 0) tmp.copy(hor).lerp(zen, Math.pow(Math.min(1, y * 1.15), 0.7));
    else tmp.copy(hor).lerp(gnd, Math.min(1, -y * 4));
    col.setXYZ(i, tmp.r, tmp.g, tmp.b);
  }
  col.needsUpdate = true;
}

// ------------------------------------------------------------------ buildings & decor

/** Stone/timber cottage with pitched roof, chimney and a warm glowing window. */
export function cottage(): THREE.Group {
  const g = caster(new THREE.Group());
  const wall = lmat('#e0d4b8', stoneTexture(false));
  const timber = lmat('#5a3a22', barkTexture());
  g.add(mesh(box(2.2, 1.5, 1.7), wall, 0, 0.75, 0));
  g.add(mesh(box(2.3, 0.3, 1.8), lmat('#8a8478', stoneTexture(true)), 0, 0.15, 0));
  for (const x of [-1.08, 1.08]) for (const z of [-0.83, 0.83]) g.add(mesh(box(0.14, 1.5, 0.14), timber, x, 0.75, z));
  g.add(mesh(box(2.3, 0.12, 1.8), timber, 0, 1.5, 0));
  // pitched roof: two slanted slabs
  const roof = lmat('#9a4a32', pathTexture('cobble', '#9a4a32'));
  for (const s of [-1, 1]) {
    const slab = mesh(box(2.5, 0.1, 1.2), roof, 0, 1.92, s * 0.48);
    slab.rotation.x = s * 0.72;
    g.add(slab);
  }
  // gable ends
  const gable = cachedGeo('gable', () => {
    const shape = new THREE.Shape();
    shape.moveTo(-0.85, 0);
    shape.lineTo(0.85, 0);
    shape.lineTo(0, 0.75);
    shape.closePath();
    return new THREE.ShapeGeometry(shape).rotateY(Math.PI / 2);
  });
  for (const x of [-1.1, 1.1]) {
    const gm = mesh(gable, wall, x, 1.55, 0);
    if (x < 0) gm.rotation.y = Math.PI;
    g.add(gm);
  }
  g.add(mesh(box(0.35, 0.9, 0.35), lmat('#7a7068', stoneTexture(false)), 0.65, 2.2, -0.35));
  g.add(mesh(box(0.5, 0.9, 0.06), timber, -0.3, 0.45, 0.86));
  g.add(mesh(box(0.42, 0.34, 0.05), mat('#ffd880', '#ffb030', 1.2), 0.55, 0.95, 0.87));
  g.add(mesh(box(0.05, 0.34, 0.06), timber, 0.55, 0.95, 0.88));
  return g;
}

/** Goblin hut: round wattle wall + conical thatch roof with poles. */
export function goblinHut(): THREE.Group {
  const g = new THREE.Group();
  g.add(caster(mesh(cyl(1.15, 1.25, 1.0, 12), lmat('#7a6040', barkTexture()), 0, 0.5, 0)));
  g.add(caster(mesh(cone(1.55, 1.4, 12), lmat('#8a7a42', foliageTexture()), 0, 1.65, 0)));
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const p = mesh(cyl(0.03, 0.04, 0.8, 4), mat('#4a3020'), Math.cos(a) * 0.2, 2.45, Math.sin(a) * 0.2);
    p.rotation.set(Math.sin(a) * 0.4, 0, -Math.cos(a) * 0.4);
    g.add(p);
  }
  g.add(mesh(box(0.55, 0.75, 0.06), mat('#1a1208'), 0, 0.38, 1.2));
  g.add(mesh(sphere(0.12, 8, 6), mat('#e8dcc0'), 0, 1.15, 1.25)); // skull trophy
  return g;
}

/** Campfire: ring of stones, crossed logs, animated flame. Pair with a flickering point light. */
export function campfire(size = 1): THREE.Group {
  const c = new THREE.Group();
  const logMat = lmat('#5a3a22', barkTexture());
  for (let i = 0; i < 4; i++) {
    const log = mesh(cyl(0.07, 0.08, 0.8, 7), logMat, 0, 0.08, 0);
    log.rotation.set(Math.PI / 2, 0, (i * Math.PI) / 4);
    c.add(log);
  }
  const stone = lmat('#6a6862', stoneTexture(false));
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    c.add(mesh(boulderGeo(0.12, i % 6), stone, Math.cos(a) * 0.55, 0.06, Math.sin(a) * 0.55));
  }
  const f = flame('#ff8a20', 1.6);
  f.position.y = 0.05;
  c.add(f);
  c.add(mesh(sphere(0.28, 8, 6), basic('#ff9a30', 0.25), 0, 0.3, 0));
  c.scale.setScalar(size);
  return c;
}

/** Wooden fence line (posts + two rails). */
export function fenceLine(x0: number, z0: number, x1: number, z1: number): THREE.Group {
  const g = new THREE.Group();
  const wood = lmat('#8a6a42', barkTexture());
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.round(len / 1.3));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    g.add(mesh(cyl(0.06, 0.075, 0.85, 6), wood, x0 + (x1 - x0) * t, 0.42, z0 + (z1 - z0) * t));
  }
  const ang = Math.atan2(x1 - x0, z1 - z0);
  for (const y of [0.36, 0.64]) {
    const rail = mesh(box(0.06, 0.08, len), wood, (x0 + x1) / 2, y, (z0 + z1) / 2);
    rail.rotation.y = ang;
    g.add(rail);
  }
  return g;
}

/** Tapered mossy pillar (optionally broken). */
export function mossyPillar(h = 3.2, broken = false): THREE.Group {
  const p = caster(new THREE.Group());
  const st = lmat('#8a8890', stoneTexture(true));
  p.add(mesh(box(0.85, 0.3, 0.85), st, 0, 0.15, 0));
  const shaft = broken ? h * 0.55 : h;
  p.add(mesh(cyl(0.3, 0.36, shaft, 10), st, 0, 0.3 + shaft / 2, 0));
  if (!broken) p.add(mesh(box(0.85, 0.3, 0.85), st, 0, 0.3 + shaft + 0.15, 0));
  else p.add(mesh(boulderGeo(0.3, 3), st, 0.6, 0.15, 0.3));
  return p;
}

/** Glowing dirt path decal (strip) between points. */
export function pathStrip(x0: number, z0: number, x1: number, z1: number, width: number, tex: THREE.Texture, tint = '#ffffff'): { mesh: THREE.Mesh; geo: THREE.BufferGeometry } {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const geo = new THREE.PlaneGeometry(width, len, 1, 1).rotateX(-Math.PI / 2);
  // UVs scaled so the texture keeps its aspect along the strip
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (width / 2), uv.getY(i) * (len / 2));
  const m = new THREE.Mesh(geo, lmat(tint, tex));
  m.position.set((x0 + x1) / 2, 0.015, (z0 + z1) / 2);
  m.rotation.y = Math.atan2(x1 - x0, z1 - z0);
  m.receiveShadow = true;
  return { mesh: m, geo };
}

// ------------------------------------------------------------------ smithy stations

/** A built smithing station (furnace / anvil): `root` is raycast for taps; `glow` pulses (furnace embers). */
export interface StationVisual {
  kind: 'furnace' | 'anvil';
  key: string;
  root: THREE.Group;
  /** World height of the floating label anchor. */
  height: number;
  /** Warm parts whose scale pulses (ember mouth / hot ingot). */
  glow: THREE.Object3D[];
}

/**
 * Sculpted stone furnace: rough stone base, a tapering chimney with a capstone, an arched mouth
 * full of glowing embers and a soft additive heat halo. Only the chimney stack casts a shadow
 * (one caster), everything else is shadow-free.
 */
export function furnace(): { root: THREE.Group; glow: THREE.Object3D[] } {
  const g = new THREE.Group();
  const stone = lmat('#8a7e70', stoneTexture(true));
  const dark = lmat('#4a423a', stoneTexture(false));
  g.add(mesh(box(1.5, 0.95, 1.3), stone, 0, 0.475, 0));
  g.add(mesh(box(1.62, 0.12, 1.42), dark, 0, 0.98, 0));
  g.add(caster(mesh(taper(0.42, 0.55, 1.9, 8), stone, 0.15, 1.95, -0.15)));
  g.add(mesh(cyl(0.5, 0.48, 0.16, 8), dark, 0.15, 2.95, -0.15));
  // arched ember mouth on the front (+z)
  g.add(mesh(box(0.66, 0.5, 0.08), basic('#1a0e08'), 0, 0.42, 0.62));
  const arch = mesh(cyl(0.33, 0.33, 0.08, 12), basic('#1a0e08'), 0, 0.67, 0.62);
  arch.rotation.x = Math.PI / 2;
  g.add(arch);
  const embers = new THREE.Group();
  embers.position.set(0, 0.34, 0.6);
  embers.add(mesh(sphere(0.22, 10, 8), basic('#ff7a1e')));
  embers.children[0].scale.set(1.3, 0.55, 0.4);
  for (const [x, y] of [[-0.14, 0.06], [0.12, 0.08], [0, 0.16]] as const) embers.add(mesh(sphere(0.07, 8, 6), basic('#ffd27a'), x, y, 0.06));
  g.add(embers);
  const halo = new THREE.Group();
  halo.position.set(0, 0.5, 0.75);
  const haloMesh = mesh(sphere(0.5, 12, 8), basic('#ff8a30', 0.22));
  haloMesh.scale.set(1.1, 0.8, 0.5);
  halo.add(haloMesh);
  g.add(halo);
  // coal heap and bellows on the side
  const coal = lmat('#222020', stoneTexture(false));
  for (const [x, z, r] of [[-0.95, 0.5, 0.14], [-1.05, 0.72, 0.11], [-0.82, 0.74, 0.1]] as const) g.add(mesh(boulderGeo(r, 2), coal, x, r * 0.7, z));
  const bellows = new THREE.Group();
  bellows.position.set(0.95, 0.5, 0.2);
  bellows.add(mesh(box(0.34, 0.12, 0.5), lmat('#6a4426', barkTexture()), 0, 0, 0));
  bellows.add(mesh(cone(0.05, 0.3, 6), mat('#4a4a50'), 0, 0, -0.38).rotateX(-Math.PI / 2));
  g.add(bellows);
  return { root: g, glow: [embers, halo] };
}

/** Heavy iron anvil on an oak stump, with a hammer resting on it and a glowing hot ingot. */
export function anvilStation(): { root: THREE.Group; glow: THREE.Object3D[] } {
  const g = new THREE.Group();
  const iron = lmat('#3e4046');
  const ironHi = mat('#55585f');
  g.add(mesh(taper(0.32, 0.4, 0.5, 10), lmat('#6a4a2a', barkTexture()), 0, 0.25, 0));
  g.add(mesh(box(0.3, 0.2, 0.26), iron, 0, 0.6, 0));
  g.add(mesh(box(0.72, 0.16, 0.32), ironHi, 0.05, 0.78, 0));
  const horn = mesh(cone(0.13, 0.36, 8), iron, -0.48, 0.78, 0);
  horn.rotation.z = Math.PI / 2;
  g.add(horn);
  const hammer = new THREE.Group();
  hammer.position.set(0.18, 0.9, 0.05);
  hammer.rotation.y = 0.6;
  hammer.add(mesh(cyl(0.025, 0.025, 0.5, 6), lmat('#4a2e16'), 0.12, 0, 0).rotateZ(Math.PI / 2));
  hammer.add(mesh(box(0.1, 0.1, 0.18), ironHi, -0.12, 0.02, 0));
  g.add(hammer);
  const ingot = mesh(box(0.2, 0.05, 0.08), basic('#ff8a30'), -0.12, 0.88, 0.04);
  g.add(ingot);
  return { root: g, glow: [ingot] };
}
