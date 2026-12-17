/** Procedural zone environments. Each returns a group plus lighting/fog settings. */
import * as THREE from 'three';
import { basic, box, circle, cone, cyl, flame, ico, mat, mesh, rock, torch, tree } from './builders.ts';

export type SceneZone = 'farm' | 'woods' | 'crypt' | 'peak' | 'vault';

export interface ZoneEnv {
  group: THREE.Group;
  sky: string;
  fog: [string, number, number];
  hemi: [string, string, number];
  sun: [string, number];
  /** Point lights that should flicker. */
  flickers: { light: THREE.PointLight; base: number }[];
  /** Objects that slowly spin (windmill blades) */
  spinners: THREE.Object3D[];
  /** Owned geometries to dispose when the zone is swapped. */
  owned: THREE.BufferGeometry[];
  ownedMats: THREE.Material[];
}

/** Seeded random for deterministic prop placement. */
function prng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function ground(colors: string[], seed: number, size = 40, bump = 0.25, flatRadius = 7): { mesh: THREE.Mesh; geo: THREE.BufferGeometry; m: THREE.Material } {
  const geo = new THREE.PlaneGeometry(size, size, 28, 28).toNonIndexed();
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const rand = prng(seed);
  const heights = new Map<string, number>();
  const shades = new Map<string, THREE.Color>();
  const cols = colors.map((c) => new THREE.Color(c));
  const colorArr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const key = `${x.toFixed(2)},${z.toFixed(2)}`;
    if (!heights.has(key)) {
      const d = Math.hypot(x, z);
      const amp = d < flatRadius ? 0.02 : bump * Math.min(1, (d - flatRadius) / 6) * 3;
      heights.set(key, (rand() - 0.3) * amp);
    }
    pos.setY(i, heights.get(key)!);
  }
  // colour per triangle (flat facets)
  for (let i = 0; i < pos.count; i += 3) {
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const key = `${Math.round(cx)},${Math.round(cz)}`;
    let c = shades.get(key);
    if (!c) {
      c = cols[Math.floor(rand() * cols.length)].clone().multiplyScalar(0.9 + rand() * 0.2);
      shades.set(key, c);
    }
    for (let k = 0; k < 3; k++) colorArr.set([c.r, c.g, c.b], (i + k) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
  geo.computeVertexNormals();
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  return { mesh: new THREE.Mesh(geo, m), geo, m };
}

function pointLight(env: ZoneEnv, color: string, intensity: number, x: number, y: number, z: number, flicker = true) {
  const l = new THREE.PointLight(color, intensity, 9, 1.2);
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

/** Ring of props around the play area, leaving the centre clear. */
function scatter(env: ZoneEnv, seed: number, count: number, minR: number, maxR: number, make: (r: () => number) => THREE.Object3D) {
  const r = prng(seed);
  for (let i = 0; i < count; i++) {
    const a = r() * Math.PI * 2;
    const d = minR + r() * (maxR - minR);
    place(env.group, make(r), Math.cos(a) * d, Math.sin(a) * d, r() * Math.PI * 2);
  }
}

function newEnv(): ZoneEnv {
  return {
    group: new THREE.Group(),
    sky: '#000',
    fog: ['#000', 10, 40],
    hemi: ['#fff', '#444', 1.5],
    sun: ['#fff', 2],
    flickers: [],
    spinners: [],
    owned: [],
    ownedMats: [],
  };
}

function addGround(env: ZoneEnv, colors: string[], seed: number, bump?: number) {
  const g = ground(colors, seed, 44, bump);
  env.group.add(g.mesh);
  env.owned.push(g.geo);
  env.ownedMats.push(g.m);
}

// ------------------------------------------------------------------ zones

function farm(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, { sky: '#8ec5e8', fog: ['#b8d8e8', 18, 42], hemi: ['#dff0ff', '#4a6a2a', 1.7], sun: ['#fff2d8', 2.4] });
  addGround(env, ['#5a9a3a', '#4f8f34', '#66a842', '#5c9438'], 11);
  const g = env.group;
  // dirt path
  for (let i = 0; i < 9; i++) g.add(mesh(box(1.6, 0.04, 1.3), mat(i % 2 ? '#9a7a4a' : '#8e6e40'), -0.4 + Math.sin(i * 0.7) * 0.4, 0.02, 9 - i * 1.25));
  // fences (rails + posts) on three sides
  const wood = mat('#7a5a32');
  const fenceLine = (x0: number, z0: number, x1: number, z1: number) => {
    const n = Math.round(Math.hypot(x1 - x0, z1 - z0) / 1.2);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      g.add(mesh(box(0.12, 0.8, 0.12), wood, x0 + (x1 - x0) * t, 0.4, z0 + (z1 - z0) * t));
    }
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ang = Math.atan2(x1 - x0, z1 - z0);
    for (const y of [0.35, 0.62]) {
      const rail = mesh(box(0.06, 0.08, len), wood, (x0 + x1) / 2, y, (z0 + z1) / 2);
      rail.rotation.y = ang;
      g.add(rail);
    }
  };
  fenceLine(-7, -6, 7, -6);
  fenceLine(-7, -6, -7, 5);
  fenceLine(7, -6, 7, 5);
  // cottage
  const cottage = new THREE.Group();
  cottage.add(mesh(box(3, 1.8, 2.4), mat('#d8cbb0'), 0, 0.9, 0));
  for (const x of [-1.45, 1.45]) cottage.add(mesh(box(0.14, 1.8, 2.45), mat('#5a3a22'), x, 0.9, 0));
  cottage.add(mesh(box(3.1, 0.14, 2.5), mat('#5a3a22'), 0, 1.8, 0));
  const roof = mesh(cone(2.25, 1.4, 4), mat('#8a3a2a'), 0, 2.5, 0);
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.8);
  cottage.add(roof);
  cottage.add(mesh(box(0.6, 1.0, 0.06), mat('#4a2a18'), 0, 0.5, 1.21));
  cottage.add(mesh(box(0.5, 0.4, 0.06), mat('#f2d880', '#a08020', 0.5), 0.9, 1.1, 1.21));
  cottage.add(mesh(box(0.4, 0.8, 0.4), mat('#7a7068'), 0.9, 2.8, -0.4));
  place(g, cottage, -9.5, -9, 0.5);
  // windmill
  const mill = new THREE.Group();
  mill.add(mesh(cyl(0.8, 1.2, 4, 8), mat('#cfc2a8'), 0, 2, 0));
  mill.add(mesh(cone(1.0, 1.2, 8), mat('#6a3a2a'), 0, 4.6, 0));
  const blades = new THREE.Group();
  blades.position.set(0, 3.6, 1.0);
  for (let i = 0; i < 4; i++) {
    const b = new THREE.Group();
    b.rotation.z = (i * Math.PI) / 2;
    b.add(mesh(box(0.1, 2.4, 0.04), mat('#5a3a22'), 0, 1.2, 0));
    b.add(mesh(box(0.5, 1.8, 0.02), mat('#e8dcc8'), 0.3, 1.4, 0));
    blades.add(b);
  }
  blades.add(mesh(box(0.25, 0.25, 0.3), mat('#3a2a1a')));
  mill.add(blades);
  env.spinners.push(blades);
  place(g, mill, 10, -11, -0.6);
  // pond
  g.add(mesh(circle(2.4, 12), mat('#3a7ab8', '#1a4a7a', 0.25), 9, 0.04, 5));
  g.add(mesh(circle(2.7, 12), mat('#8a7a5a'), 9, 0.025, 5));
  for (let i = 0; i < 5; i++) {
    const a = i * 1.3;
    g.add(mesh(cyl(0.03, 0.03, 0.7, 4), mat('#4a6a2a'), 9 + Math.cos(a) * 2.6, 0.35, 5 + Math.sin(a) * 2.6));
  }
  // hay bales & trees
  place(g, mesh(cyl(0.5, 0.5, 0.8, 8), mat('#d8b860'), 0, 0.5, 0).rotateZ(Math.PI / 2), -5, 3);
  place(g, mesh(cyl(0.5, 0.5, 0.8, 8), mat('#d8b860'), 0, 0.5, 0).rotateZ(Math.PI / 2), -5.2, 4.3);
  scatter(env, 7, 16, 12, 19, (r) => tree(r() > 0.3 ? 'oak' : 'pine', 0.9 + r() * 0.5));
  scatter(env, 9, 10, 8, 14, (r) => rock('#8a8478', 0.5 + r() * 0.5));
  // flowers
  scatter(env, 13, 24, 4, 11, (r) => mesh(ico(0.08), mat(['#f0e050', '#e05050', '#f0f0f0', '#c060e0'][Math.floor(r() * 4)]), 0, 0.1, 0));
  return env;
}

function woods(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, { sky: '#1e2a22', fog: ['#1e2a22', 9, 26], hemi: ['#8aa890', '#1a2a14', 1.0], sun: ['#c8d8b0', 1.1] });
  addGround(env, ['#2f4a24', '#344f26', '#29421f', '#3a5428'], 21, 0.35);
  const g = env.group;
  scatter(env, 3, 34, 7.5, 20, (r) => tree(r() > 0.25 ? 'pine' : 'oak', 1 + r() * 0.7));
  scatter(env, 5, 12, 5, 12, (r) => rock('#4a4a42', 0.4 + r() * 0.6));
  scatter(env, 6, 20, 4, 10, (r) => mesh(ico(0.25 + r() * 0.2), mat('#2a5a2a'), 0, 0.15, 0)); // bushes
  // campfires
  const camp = (x: number, z: number) => {
    const c = new THREE.Group();
    for (let i = 0; i < 4; i++) {
      const log = mesh(cyl(0.07, 0.07, 0.8, 5), mat('#4a3020'), 0, 0.08, 0);
      log.rotation.set(Math.PI / 2, 0, (i * Math.PI) / 4);
      log.rotateX(0);
      c.add(log);
    }
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      c.add(mesh(dodecaStone(), mat('#5a5a52'), Math.cos(a) * 0.55, 0.08, Math.sin(a) * 0.55));
    }
    const f = flame('#ff8a20', 1.6);
    f.position.y = 0.05;
    c.add(f);
    place(g, c, x, z);
    pointLight(env, '#ff9a40', 6, x, 1.2, z);
  };
  camp(-4.5, -3);
  camp(5, 2.5);
  // barricades
  const barricade = () => {
    const b = new THREE.Group();
    for (const s of [-1, 1]) {
      const p = mesh(cyl(0.08, 0.08, 1.8, 5), mat('#5a3a22'), 0, 0.6, 0);
      p.rotation.z = s * 0.7;
      b.add(p);
    }
    b.add(mesh(cyl(0.07, 0.07, 2.2, 5), mat('#6a4a2a'), 0, 0.6, 0).rotateZ(Math.PI / 2));
    for (const x of [-0.9, 0.9]) b.add(mesh(cone(0.08, 0.4, 4), mat('#6a4a2a'), x, 1.1, 0));
    return b;
  };
  place(g, barricade(), -2, -7, 0.2);
  place(g, barricade(), 2.6, -7.3, -0.2);
  place(g, barricade(), 7, -3, 1.2);
  // goblin tent
  const tent = mesh(cone(1.4, 1.8, 4), mat('#6a5a3a'), 0, 0.9, 0);
  place(g, tent, -8, -6, 0.6);
  return env;
}

let _stone: THREE.BufferGeometry | null = null;
function dodecaStone() {
  if (!_stone) _stone = new THREE.DodecahedronGeometry(0.12, 0);
  return _stone;
}

function crypt(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, { sky: '#120e18', fog: ['#1a1424', 8, 24], hemi: ['#7a70a0', '#141018', 0.8], sun: ['#a8a0d0', 0.7] });
  addGround(env, ['#3a3840', '#34323a', '#42404a', '#2e2c34'], 31, 0.15);
  const g = env.group;
  // floor tiles in the arena
  for (let x = -4; x <= 4; x++)
    for (let z = -4; z <= 4; z++) {
      if (Math.hypot(x, z) > 5) continue;
      g.add(mesh(box(0.96, 0.06, 0.96), mat((x + z) % 2 === 0 ? '#4a4852' : '#3e3c46'), x, 0.03, z));
    }
  // tombstones
  scatter(env, 17, 18, 6, 13, (r) => {
    const t = new THREE.Group();
    const h = 0.6 + r() * 0.4;
    t.add(mesh(box(0.55, h, 0.14), mat('#6a6872'), 0, h / 2, 0));
    if (r() > 0.5) t.add(mesh(cyl(0.275, 0.275, 0.14, 8), mat('#6a6872'), 0, h, 0).rotateX(Math.PI / 2));
    else t.add(mesh(box(0.14, 0.5, 0.15), mat('#5a5862'), 0, h + 0.1, 0), mesh(box(0.4, 0.12, 0.15), mat('#5a5862'), 0, h + 0.15, 0));
    t.rotation.z = (r() - 0.5) * 0.25;
    return t;
  });
  // pillars
  const pillar = () => {
    const p = new THREE.Group();
    p.add(mesh(box(0.8, 0.3, 0.8), mat('#4a4852'), 0, 0.15, 0));
    p.add(mesh(cyl(0.3, 0.34, 3.2, 8), mat('#5a5862'), 0, 1.9, 0));
    p.add(mesh(box(0.8, 0.3, 0.8), mat('#4a4852'), 0, 3.6, 0));
    return p;
  };
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    place(g, pillar(), Math.cos(a) * 6.5, Math.sin(a) * 6.5);
  }
  // torches: purple & green
  const torchSpots: [number, number, string][] = [[-5, -4, '#b060ff'], [5, -4, '#50ff90'], [-5.5, 3.5, '#50ff90'], [5.5, 3.5, '#b060ff']];
  for (const [x, z, c] of torchSpots) {
    place(g, torch(c), x, z);
    pointLight(env, c, 4, x, 1.8, z);
  }
  // crypt entrance
  const ent = new THREE.Group();
  ent.add(mesh(box(4, 2.6, 1.2), mat('#3a3842'), 0, 1.3, 0));
  ent.add(mesh(box(1.4, 1.8, 0.1), basic('#05030a'), 0, 0.9, 0.61));
  ent.add(mesh(cone(2.9, 1.1, 4), mat('#2e2c34'), 0, 3.15, 0).rotateY(Math.PI / 4));
  place(g, ent, 0, -10);
  scatter(env, 19, 8, 11, 18, (r) => tree('dead', 1 + r() * 0.5));
  // low mist
  for (let i = 0; i < 10; i++) {
    const r = prng(40 + i);
    g.add(mesh(circle(1.5 + r() * 2, 8), basic('#8070a0', 0.08), (r() - 0.5) * 18, 0.15 + i * 0.01, (r() - 0.5) * 18));
  }
  return env;
}

function peak(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, { sky: '#2a0e08', fog: ['#3a140a', 10, 30], hemi: ['#ffb080', '#200a04', 0.9], sun: ['#ff9050', 1.6] });
  addGround(env, ['#1e1a1c', '#252022', '#18151a', '#2a2426'], 41, 0.45);
  const g = env.group;
  // lava cracks
  const lava = mat('#ff5a10', '#ff4a00', 1.2);
  const rand = prng(5);
  for (let i = 0; i < 14; i++) {
    const c = mesh(box(0.12, 0.03, 1.5 + rand() * 2.5), lava, (rand() - 0.5) * 16, 0.03, (rand() - 0.5) * 16);
    c.rotation.y = rand() * Math.PI;
    g.add(c);
  }
  // lava pools
  for (const [x, z, r] of [[-7, -5, 2], [8, -3, 1.6], [6, 7, 1.8], [-8, 6, 1.4]] as const) {
    g.add(mesh(circle(r, 10), basic('#ff6a10'), x, 0.05, z));
    g.add(mesh(circle(r * 0.6, 8), basic('#ffd040'), x, 0.06, z));
    pointLight(env, '#ff6a20', 5, x, 1.2, z);
  }
  // basalt spires
  scatter(env, 23, 22, 8, 19, (r) => {
    const s = new THREE.Group();
    const h = 2 + r() * 4;
    s.add(mesh(cone(0.6 + r() * 0.6, h, 5), mat('#2a2426'), 0, h / 2, 0));
    if (r() > 0.6) s.add(mesh(cone(0.4, h * 0.6, 5), mat('#352e30'), 0.6, h * 0.3, 0.2));
    return s;
  });
  scatter(env, 25, 12, 5, 10, (r) => rock('#2e2829', 0.5 + r() * 0.8));
  // floating embers
  for (let i = 0; i < 16; i++) {
    const e = mesh(box(0.06, 0.06, 0.06), basic('#ffa040'), (rand() - 0.5) * 18, 0.5 + rand() * 4, (rand() - 0.5) * 18);
    e.userData.ember = rand() * 10;
    g.add(e);
  }
  return env;
}

function vault(): ZoneEnv {
  const env = newEnv();
  Object.assign(env, { sky: '#120c06', fog: ['#1a1208', 10, 26], hemi: ['#ffd8a0', '#1a1008', 0.9], sun: ['#ffd090', 1.2] });
  addGround(env, ['#4a3e30', '#433829', '#3e3326', '#504334'], 51, 0.1);
  const g = env.group;
  for (let x = -5; x <= 5; x++)
    for (let z = -5; z <= 5; z++) {
      if (Math.hypot(x, z) > 6) continue;
      g.add(mesh(box(0.98, 0.06, 0.98), mat((x + z) % 2 === 0 ? '#5a4c3a' : '#4e4232'), x, 0.03, z));
    }
  // arches
  const arch = () => {
    const a = new THREE.Group();
    const stone = mat('#6a5e50');
    a.add(mesh(box(0.7, 3.4, 0.7), stone, -1.6, 1.7, 0), mesh(box(0.7, 3.4, 0.7), stone, 1.6, 1.7, 0));
    a.add(mesh(box(4, 0.6, 0.8), stone, 0, 3.6, 0));
    a.add(mesh(box(1.2, 0.5, 0.82), mat('#d4a843', '#6a5010', 0.4), 0, 3.6, 0.01));
    return a;
  };
  for (let i = 0; i < 5; i++) {
    const ang = Math.PI + (i / 4) * Math.PI;
    const o = arch();
    place(g, o, Math.cos(ang) * 8.5, Math.sin(ang) * 8.5, -ang + Math.PI / 2);
  }
  // gold piles
  const goldPile = (s: number) => {
    const p = new THREE.Group();
    const gold = mat('#e8b838', '#8a6010', 0.5);
    p.add(mesh(cone(0.9 * s, 0.7 * s, 7), gold, 0, 0.35 * s, 0));
    for (let i = 0; i < 6; i++) p.add(mesh(cyl(0.12, 0.12, 0.04, 8), gold, Math.cos(i) * s, 0.03, Math.sin(i * 1.7) * s));
    p.add(mesh(ico(0.12), basic('#e03050'), 0.2 * s, 0.6 * s, 0.2 * s));
    return p;
  };
  for (const [x, z, s] of [[-5.5, -6.5, 1.2], [5.8, -6, 1], [-7.5, 0.5, 0.8], [7.5, 1, 0.9], [2.5, -8, 1.4]] as const) place(g, goldPile(s), x, z);
  // chests
  const chest = () => {
    const c = new THREE.Group();
    c.add(mesh(box(0.9, 0.5, 0.6), mat('#6a4220'), 0, 0.25, 0));
    c.add(mesh(box(0.92, 0.2, 0.62), mat('#7a5028'), 0, 0.6, 0));
    c.add(mesh(box(0.15, 0.2, 0.05), mat('#d4a843'), 0, 0.45, 0.31));
    return c;
  };
  place(g, chest(), -3.5, -6.5, 0.3);
  place(g, chest(), 3.8, -6.2, -0.4);
  // throne
  const throne = new THREE.Group();
  throne.add(mesh(box(1.6, 0.5, 1.2), mat('#5a4a3a'), 0, 0.25, 0));
  throne.add(mesh(box(1.6, 2.6, 0.3), mat('#7a1a2a'), 0, 1.3, -0.55));
  throne.add(mesh(cone(0.2, 0.5, 4), mat('#d4a843', '#6a5010', 0.4), 0, 2.85, -0.55));
  place(g, throne, 0, -4.4);
  // torches
  for (const [x, z] of [[-5, -3], [5, -3], [-5.5, 4.5], [5.5, 4.5]] as const) {
    place(g, torch('#ff9a30'), x, z);
    pointLight(env, '#ffa040', 5, x, 1.9, z);
  }
  return env;
}

export function buildZone(zone: SceneZone): ZoneEnv {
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
}
