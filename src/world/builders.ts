/**
 * Procedural low-poly builders: characters, monsters and props.
 * Everything is made from primitive geometry — zero external assets.
 * Geometries & materials are cached and shared; call disposeCaches() on teardown.
 */
import * as THREE from 'three';
import type { MonsterShape } from '../engine/monsters.ts';
import { TIER_INFO, type TierId } from '../engine/items.ts';

// ------------------------------------------------------------------ caches

const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.Material>();

function cachedGeo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key);
  if (!g) {
    g = make();
    geoCache.set(key, g);
  }
  return g as T;
}

export const box = (w: number, h: number, d: number) => cachedGeo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d));
export const cyl = (rt: number, rb: number, h: number, s = 6) =>
  cachedGeo(`c${rt},${rb},${h},${s}`, () => new THREE.CylinderGeometry(rt, rb, h, s));
export const cone = (r: number, h: number, s = 6) => cachedGeo(`k${r},${h},${s}`, () => new THREE.ConeGeometry(r, h, s));
export const ico = (r: number, d = 0) => cachedGeo(`i${r},${d}`, () => new THREE.IcosahedronGeometry(r, d));
export const dodeca = (r: number) => cachedGeo(`d${r}`, () => new THREE.DodecahedronGeometry(r, 0));
export const circle = (r: number, s = 10) =>
  cachedGeo(`o${r},${s}`, () => new THREE.CircleGeometry(r, s).rotateX(-Math.PI / 2));

/** Flat-shaded lambert material (cheap on mobile GPUs). */
export function mat(color: string | number, emissive?: string | number, emissiveIntensity = 1): THREE.Material {
  const key = `l${color}|${emissive ?? ''}|${emissiveIntensity}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({
      color,
      flatShading: true,
      emissive: emissive ?? 0x000000,
      emissiveIntensity: emissive ? emissiveIntensity : 0,
    });
    matCache.set(key, m);
  }
  return m;
}

/** Unlit material (glows, flames, rings). */
export function basic(color: string | number, opacity = 1): THREE.Material {
  const key = `u${color}|${opacity}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
    matCache.set(key, m);
  }
  return m;
}

export function disposeCaches() {
  geoCache.forEach((g) => g.dispose());
  matCache.forEach((m) => m.dispose());
  geoCache.clear();
  matCache.clear();
}

export function mesh(geo: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  return m;
}

// ------------------------------------------------------------------ rigs

/** Named parts the animator knows how to move. */
export interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  armR?: THREE.Group;
  armL?: THREE.Group;
  legL?: THREE.Group;
  legR?: THREE.Group;
  head?: THREE.Object3D;
  height: number;
  /** Radius for the target ring. */
  radius: number;
  quadruped?: boolean;
  spin?: THREE.Object3D[];
  wings?: THREE.Object3D[];
}

export interface HumanoidLook {
  skin: string;
  shirt: string;
  pants: string;
  hair?: string;
  weapon?: string; // tint colour of sword
  shield?: string;
  helm?: string;
  body?: string; // platebody tint overrides shirt
  legs?: string;
  weaponKind?: 'sword' | 'club' | 'staff' | 'hammer' | 'none';
  staffGlow?: string;
  ears?: boolean;
  robe?: boolean;
  hat?: string;
  crown?: boolean;
  horns?: boolean;
  wings?: string;
  bony?: boolean;
  eyeGlow?: string;
}

function limb(len: number, thick: number, material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(box(thick, len, thick), material, 0, -len / 2, 0));
  return g;
}

export function buildHumanoid(look: HumanoidLook): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const thick = look.bony ? 0.1 : 0.2;
  const torsoMat = mat(look.body ?? look.shirt);
  const legMat = mat(look.legs ?? look.pants);
  const skinMat = mat(look.skin);

  // legs
  const legL = limb(0.62, thick + 0.02, legMat);
  legL.position.set(-0.13, 0.66, 0);
  const legR = limb(0.62, thick + 0.02, legMat);
  legR.position.set(0.13, 0.66, 0);
  body.add(legL, legR);
  // feet
  legL.add(mesh(box(0.2, 0.08, 0.28), mat('#3a2a1c'), 0, -0.62, 0.04));
  legR.add(mesh(box(0.2, 0.08, 0.28), mat('#3a2a1c'), 0, -0.62, 0.04));

  // torso
  if (look.robe) {
    body.add(mesh(cyl(0.22, 0.42, 0.95, 6), torsoMat, 0, 0.82, 0));
  } else if (look.bony) {
    body.add(mesh(box(0.34, 0.5, 0.16), torsoMat, 0, 1.0, 0));
    for (let i = 0; i < 3; i++) body.add(mesh(box(0.4, 0.04, 0.2), mat('#cfc8b4'), 0, 0.88 + i * 0.12, 0));
  } else {
    body.add(mesh(box(0.5, 0.6, 0.28), torsoMat, 0, 1.0, 0));
    body.add(mesh(box(0.52, 0.08, 0.3), mat('#4a3220'), 0, 0.72, 0)); // belt
  }

  // head
  const head = new THREE.Group();
  head.position.set(0, 1.5, 0);
  head.add(mesh(box(0.34, 0.36, 0.32), skinMat));
  const eyeMat = look.eyeGlow ? basic(look.eyeGlow) : mat('#1a1410');
  head.add(mesh(box(0.06, 0.06, 0.02), eyeMat, -0.08, 0.03, 0.165));
  head.add(mesh(box(0.06, 0.06, 0.02), eyeMat, 0.08, 0.03, 0.165));
  if (look.hair && !look.helm && !look.hat) head.add(mesh(box(0.36, 0.1, 0.34), mat(look.hair), 0, 0.19, -0.01));
  if (look.helm) {
    head.add(mesh(box(0.4, 0.3, 0.38), mat(look.helm), 0, 0.08, 0));
    head.add(mesh(box(0.3, 0.05, 0.02), mat('#111'), 0, 0.04, 0.2)); // visor slit
  }
  if (look.hat) {
    head.add(mesh(cyl(0.32, 0.32, 0.04, 8), mat(look.hat), 0, 0.18, 0));
    head.add(mesh(cone(0.2, 0.55, 6), mat(look.hat), 0, 0.46, 0));
  }
  if (look.crown) {
    const gold = mat('#e0b03a', '#7a5a10', 0.6);
    head.add(mesh(cyl(0.22, 0.22, 0.1, 8), gold, 0, 0.24, 0));
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      head.add(mesh(cone(0.05, 0.14, 4), gold, Math.sin(a) * 0.2, 0.34, Math.cos(a) * 0.2));
    }
  }
  if (look.ears) {
    const ear = mat(look.skin);
    const l = mesh(cone(0.07, 0.26, 4), ear, -0.24, 0.06, 0);
    l.rotation.z = Math.PI / 2;
    const r = mesh(cone(0.07, 0.26, 4), ear, 0.24, 0.06, 0);
    r.rotation.z = -Math.PI / 2;
    head.add(l, r);
  }
  if (look.horns) {
    const horn = mat('#2a1a14');
    const l = mesh(cone(0.06, 0.3, 5), horn, -0.14, 0.3, 0);
    l.rotation.z = 0.4;
    const r = mesh(cone(0.06, 0.3, 5), horn, 0.14, 0.3, 0);
    r.rotation.z = -0.4;
    head.add(l, r);
  }
  body.add(head);

  // arms (pivot at shoulder)
  const armMat = look.body ? mat(look.body) : look.bony ? skinMat : mat(look.shirt);
  const armR = limb(0.55, thick, armMat);
  armR.position.set(0.33, 1.26, 0);
  const armL = limb(0.55, thick, armMat);
  armL.position.set(-0.33, 1.26, 0);
  armR.add(mesh(box(0.12, 0.12, 0.12), skinMat, 0, -0.58, 0));
  armL.add(mesh(box(0.12, 0.12, 0.12), skinMat, 0, -0.58, 0));
  body.add(armR, armL);

  // weapon in right hand, pointing forward
  const kind = look.weaponKind ?? (look.weapon ? 'sword' : 'none');
  if (kind !== 'none') {
    const w = new THREE.Group();
    w.position.set(0, -0.6, 0.02);
    w.rotation.x = Math.PI / 2;
    if (kind === 'sword') {
      const blade = mat(look.weapon ?? '#999', look.weapon, 0.12);
      w.add(mesh(box(0.06, 0.08, 0.06), mat('#4a3220'), 0, -0.04, 0));
      w.add(mesh(box(0.24, 0.05, 0.06), mat('#6a5030'), 0, 0.02, 0));
      w.add(mesh(box(0.07, 0.72, 0.025), blade, 0, 0.4, 0));
      w.add(mesh(cone(0.05, 0.1, 4), blade, 0, 0.81, 0));
    } else if (kind === 'club') {
      w.add(mesh(cyl(0.05, 0.09, 0.6, 5), mat('#6a4a2a'), 0, 0.3, 0));
    } else if (kind === 'hammer') {
      w.add(mesh(cyl(0.05, 0.05, 1.0, 5), mat('#5a3a1a'), 0, 0.45, 0));
      w.add(mesh(box(0.42, 0.26, 0.26), mat(look.weapon ?? '#777'), 0, 0.95, 0));
    } else if (kind === 'staff') {
      w.add(mesh(cyl(0.035, 0.035, 1.3, 5), mat('#3a2a1a'), 0, 0.4, 0));
      w.add(mesh(ico(0.1), basic(look.staffGlow ?? '#a070ff'), 0, 1.1, 0));
    }
    armR.add(w);
  }
  if (look.shield) {
    const s = mesh(box(0.08, 0.52, 0.42), mat(look.shield), -0.08, -0.4, 0.06);
    armL.add(s);
    armL.add(mesh(box(0.1, 0.1, 0.1), mat('#d4a843'), -0.13, -0.4, 0.06));
  }
  if (look.wings) {
    const wm = mat(look.wings);
    const wl = new THREE.Group();
    wl.position.set(-0.15, 1.2, -0.16);
    const wr = new THREE.Group();
    wr.position.set(0.15, 1.2, -0.16);
    wl.add(mesh(box(0.8, 0.5, 0.03), wm, -0.4, 0.1, 0));
    wr.add(mesh(box(0.8, 0.5, 0.03), wm, 0.4, 0.1, 0));
    body.add(wl, wr);
    return { root, body, armR, armL, legL, legR, head, height: 2.0, radius: 0.55, wings: [wl, wr] };
  }
  return { root, body, armR, armL, legL, legR, head, height: 1.9, radius: 0.5 };
}

export interface GearTints {
  weapon?: TierId;
  shield?: TierId;
  helm?: TierId;
  body?: TierId;
  legs?: TierId;
}

export function buildAdventurer(gear: GearTints, palette: { shirt?: string; hair?: string; pants?: string } = {}): Rig {
  const t = (id?: TierId) => (id ? TIER_INFO[id].color : undefined);
  return buildHumanoid({
    skin: '#e0b48c',
    shirt: palette.shirt ?? '#3a5a8a',
    pants: palette.pants ?? '#4a3a2a',
    hair: palette.hair ?? '#5a3a1a',
    weapon: t(gear.weapon),
    weaponKind: gear.weapon ? 'sword' : 'none',
    shield: t(gear.shield),
    helm: t(gear.helm),
    body: t(gear.body),
    legs: t(gear.legs),
  });
}

function quadruped(opts: {
  bodyW: number; bodyH: number; bodyL: number; legH: number; color: string; head: THREE.Object3D; headZ: number; headY: number; legColor?: string; extra?: (b: THREE.Group) => void;
}): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const m = mat(opts.color);
  body.add(mesh(box(opts.bodyW, opts.bodyH, opts.bodyL), m, 0, opts.legH + opts.bodyH / 2, 0));
  const legMat = mat(opts.legColor ?? opts.color);
  const lw = Math.min(0.16, opts.bodyW * 0.28);
  const legs: THREE.Group[] = [];
  for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
    const l = limb(opts.legH, lw, legMat);
    l.position.set((x * (opts.bodyW - lw)) / 2, opts.legH, (z * (opts.bodyL - lw)) / 2.2);
    body.add(l);
    legs.push(l);
  }
  opts.head.position.set(0, opts.headY, opts.headZ);
  body.add(opts.head);
  opts.extra?.(body);
  return {
    root, body, head: opts.head, legL: legs[0], legR: legs[1], armL: legs[2], armR: legs[3],
    height: opts.headY + 0.4, radius: Math.max(opts.bodyL, opts.bodyW) * 0.7, quadruped: true,
  };
}

export function buildMonster(shape: MonsterShape, color: string, id: string): Rig {
  switch (shape) {
    case 'chicken': {
      const head = new THREE.Group();
      head.add(mesh(box(0.2, 0.24, 0.2), mat(color)));
      head.add(mesh(box(0.06, 0.12, 0.12), mat('#d0302a'), 0, 0.16, 0));
      head.add(mesh(cone(0.05, 0.14, 4), mat('#e8a020'), 0, -0.02, 0.15).rotateX(Math.PI / 2));
      head.add(mesh(box(0.04, 0.04, 0.02), mat('#111'), -0.07, 0.04, 0.1), mesh(box(0.04, 0.04, 0.02), mat('#111'), 0.07, 0.04, 0.1));
      const rig = quadruped({
        bodyW: 0.36, bodyH: 0.34, bodyL: 0.46, legH: 0.22, color, head, headZ: 0.26, headY: 0.62, legColor: '#e8a020',
        extra: (b) => b.add(mesh(box(0.22, 0.2, 0.12), mat('#e8e4da'), 0, 0.52, -0.26)),
      });
      // chickens only have 2 legs: hide back pair
      rig.armL!.visible = false;
      rig.armR!.visible = false;
      return { ...rig, height: 1.0, radius: 0.4 };
    }
    case 'rat': {
      const head = new THREE.Group();
      head.add(mesh(cone(0.16, 0.36, 5), mat(color), 0, 0, 0.1).rotateX(Math.PI / 2));
      head.add(mesh(box(0.08, 0.1, 0.03), mat('#c08a8a'), -0.1, 0.12, -0.04), mesh(box(0.08, 0.1, 0.03), mat('#c08a8a'), 0.1, 0.12, -0.04));
      head.add(mesh(box(0.04, 0.04, 0.02), basic('#ff3030'), -0.07, 0.06, 0.14), mesh(box(0.04, 0.04, 0.02), basic('#ff3030'), 0.07, 0.06, 0.14));
      return quadruped({
        bodyW: 0.4, bodyH: 0.32, bodyL: 0.8, legH: 0.16, color, head, headZ: 0.5, headY: 0.36,
        extra: (b) => {
          const tail = mesh(cyl(0.02, 0.04, 0.7, 4), mat('#c08a8a'), 0, 0.3, -0.7);
          tail.rotation.x = -1.2;
          b.add(tail);
        },
      });
    }
    case 'cow': {
      const head = new THREE.Group();
      head.add(mesh(box(0.36, 0.36, 0.42), mat(color)));
      head.add(mesh(box(0.3, 0.18, 0.12), mat('#e8a8a0'), 0, -0.1, 0.25));
      head.add(mesh(cone(0.04, 0.2, 4), mat('#e8dcc0'), -0.18, 0.24, -0.05), mesh(cone(0.04, 0.2, 4), mat('#e8dcc0'), 0.18, 0.24, -0.05));
      head.add(mesh(box(0.05, 0.05, 0.02), mat('#111'), -0.1, 0.06, 0.22), mesh(box(0.05, 0.05, 0.02), mat('#111'), 0.1, 0.06, 0.22));
      return quadruped({
        bodyW: 0.7, bodyH: 0.6, bodyL: 1.25, legH: 0.5, color, head, headZ: 0.78, headY: 1.1,
        extra: (b) => {
          const spot = mat('#2a2420');
          b.add(mesh(box(0.72, 0.3, 0.36), spot, 0, 0.95, 0.15), mesh(box(0.4, 0.25, 0.3), spot, 0.16, 0.9, -0.4));
          b.add(mesh(box(0.2, 0.12, 0.2), mat('#e8a8a0'), 0, 0.48, -0.2));
        },
      });
    }
    case 'goblin': {
      const raider = id === 'goblin_raider';
      const r = buildHumanoid({
        skin: color, shirt: raider ? '#6a3a2a' : '#5a4a2a', pants: '#3a2a1a', weaponKind: raider ? 'sword' : 'club',
        weapon: raider ? '#8e8a86' : undefined, ears: true, helm: raider ? '#6a6a6a' : undefined, shield: raider ? '#5a4030' : undefined,
      });
      r.root.scale.setScalar(0.8);
      return r;
    }
    case 'skeleton':
      return buildHumanoid({ skin: color, shirt: color, pants: color, bony: true, weapon: '#9a9a9a', weaponKind: 'sword', eyeGlow: '#60ff90', shield: '#5a5048' });
    case 'wizard':
      return buildHumanoid({ skin: '#c8b8a8', shirt: color, pants: color, robe: true, hat: color, weaponKind: 'staff', staffGlow: '#b060ff', eyeGlow: '#c080ff' });
    case 'demon':
      return buildHumanoid({ skin: color, shirt: color, pants: '#5a1a12', horns: true, wings: '#4a120e', eyeGlow: '#ffd040', weaponKind: 'none' });
    case 'gatekeeper': {
      const r = buildHumanoid({ skin: color, shirt: '#5a5a5a', pants: '#3a3a3a', ears: true, helm: '#7a7a7a', body: '#6a6a6a', shield: '#7a5a30', weapon: '#8e8a86', weaponKind: 'sword' });
      return r;
    }
    case 'shaman':
      return buildHumanoid({ skin: color, shirt: '#6a2a2a', pants: '#3a2a1a', ears: true, robe: true, weaponKind: 'staff', staffGlow: '#50ff80', eyeGlow: '#50ff80' });
    case 'king':
      return buildHumanoid({ skin: color, shirt: '#7a1a2a', pants: '#3a2a1a', ears: true, crown: true, weaponKind: 'hammer', weapon: '#d4a843', body: '#8a2a3a' });
    case 'wyrm':
      return buildWyrm(color);
  }
}

function buildWyrm(color: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const scale = mat(color);
  const belly = mat('#e0a040');
  // body segments
  body.add(mesh(box(0.9, 0.7, 1.4), scale, 0, 0.9, 0));
  body.add(mesh(box(0.7, 0.3, 1.2), belly, 0, 0.6, 0.05));
  for (let i = 0; i < 4; i++) {
    const s = 0.6 - i * 0.12;
    body.add(mesh(box(s, s * 0.8, 0.5), scale, 0, 0.85 - i * 0.12, -0.9 - i * 0.45));
  }
  body.add(mesh(cone(0.1, 0.4, 4), mat('#2a0a04'), 0, 0.55, -2.8).rotateX(-Math.PI / 2));
  // spikes
  for (let i = 0; i < 5; i++) body.add(mesh(cone(0.09, 0.28, 4), mat('#3a120a'), 0, 1.35 - i * 0.08, 0.5 - i * 0.5));
  // neck + head
  const head = new THREE.Group();
  head.position.set(0, 1.55, 0.95);
  head.add(mesh(box(0.5, 0.4, 0.7), scale, 0, 0, 0.1));
  head.add(mesh(box(0.42, 0.14, 0.5), mat('#5a1a0a'), 0, -0.22, 0.2));
  head.add(mesh(box(0.08, 0.06, 0.02), basic('#ffe060'), -0.15, 0.08, 0.46), mesh(box(0.08, 0.06, 0.02), basic('#ffe060'), 0.15, 0.08, 0.46));
  head.add(mesh(cone(0.06, 0.3, 4), mat('#2a0a04'), -0.17, 0.3, -0.15).rotateX(-0.6), mesh(cone(0.06, 0.3, 4), mat('#2a0a04'), 0.17, 0.3, -0.15).rotateX(-0.6));
  body.add(mesh(box(0.4, 0.6, 0.4), scale, 0, 1.25, 0.75));
  body.add(head);
  // legs
  const legs: THREE.Group[] = [];
  for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
    const l = limb(0.55, 0.2, scale);
    l.position.set(x * 0.42, 0.6, z * 0.45);
    body.add(l);
    legs.push(l);
  }
  // wings
  const wm = mat('#7a1a0a');
  const wl = new THREE.Group();
  wl.position.set(-0.4, 1.2, 0.1);
  wl.add(mesh(box(1.5, 0.04, 0.9), wm, -0.75, 0, 0));
  wl.add(mesh(box(0.06, 0.06, 0.95), mat('#3a0a04'), -0.75, 0.03, 0));
  const wr = new THREE.Group();
  wr.position.set(0.4, 1.2, 0.1);
  wr.add(mesh(box(1.5, 0.04, 0.9), wm, 0.75, 0, 0));
  wr.add(mesh(box(0.06, 0.06, 0.95), mat('#3a0a04'), 0.75, 0.03, 0));
  body.add(wl, wr);
  return { root, body, head, legL: legs[0], legR: legs[1], armL: legs[2], armR: legs[3], height: 2.0, radius: 1.0, quadruped: true, wings: [wl, wr] };
}

// ------------------------------------------------------------------ props

export function tree(kind: 'oak' | 'pine' | 'dead' | 'maple' | 'willow', s = 1): THREE.Group {
  const g = new THREE.Group();
  const trunk = mat(kind === 'dead' ? '#3a3028' : '#5a3a22');
  if (kind === 'pine') {
    g.add(mesh(cyl(0.12, 0.16, 0.8, 5), trunk, 0, 0.4, 0));
    const leaf = mat('#1f4a2a');
    const leaf2 = mat('#2a5a32');
    g.add(mesh(cone(0.9, 1.2, 7), leaf, 0, 1.2, 0));
    g.add(mesh(cone(0.7, 1.0, 7), leaf2, 0, 1.8, 0));
    g.add(mesh(cone(0.45, 0.8, 7), leaf, 0, 2.35, 0));
  } else if (kind === 'dead') {
    g.add(mesh(cyl(0.08, 0.16, 1.6, 5), trunk, 0, 0.8, 0));
    const b1 = mesh(cyl(0.03, 0.06, 0.7, 4), trunk, 0.22, 1.3, 0);
    b1.rotation.z = -0.8;
    const b2 = mesh(cyl(0.03, 0.06, 0.6, 4), trunk, -0.2, 1.1, 0);
    b2.rotation.z = 0.9;
    g.add(b1, b2);
  } else {
    const color = kind === 'maple' ? '#b8582a' : kind === 'willow' ? '#7a8a3a' : '#3f7a32';
    g.add(mesh(cyl(0.14, 0.2, 1.0, 6), trunk, 0, 0.5, 0));
    g.add(mesh(ico(0.75), mat(color), 0, 1.45, 0));
    g.add(mesh(ico(0.5), mat(color), 0.35, 1.25, 0.2));
    g.add(mesh(ico(0.45), mat(color), -0.3, 1.7, -0.15));
  }
  g.scale.setScalar(s);
  return g;
}

export function rock(color: string, s = 1): THREE.Mesh {
  const r = mesh(dodeca(0.4), mat(color));
  r.scale.set(s, s * 0.7, s);
  r.position.y = 0.15 * s;
  return r;
}

export function flame(color: string, size = 1): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(cone(0.16 * size, 0.42 * size, 5), basic(color), 0, 0.21 * size, 0));
  g.add(mesh(cone(0.09 * size, 0.28 * size, 5), basic('#fff2b0'), 0, 0.15 * size, 0));
  g.userData.flame = true;
  return g;
}

export function torch(flameColor: string): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(cyl(0.05, 0.07, 1.4, 5), mat('#3a2a1a'), 0, 0.7, 0));
  g.add(mesh(cyl(0.12, 0.08, 0.15, 6), mat('#2a2a2a'), 0, 1.45, 0));
  const f = flame(flameColor, 0.9);
  f.position.y = 1.5;
  g.add(f);
  return g;
}
