/**
 * Sculpted characters & monsters (rigs) + their limb animation.
 * Zero external assets: rounded Three.js primitives only (capsules, spheres,
 * lathes, tapered tubes, extruded shapes) with smooth normals.
 * All geometry/materials go through the builders.ts caches (disposed by disposeCaches()).
 */
import * as THREE from 'three';
import type { MonsterShape } from '../engine/monsters.ts';
import { TIER_INFO, TIERS, type TierId } from '../engine/items.ts';
import { basic, box, cachedGeo, capsule, cone, cyl, mesh, smat, sphere } from './builders.ts';

// ------------------------------------------------------------------ public types

export type ToolKind = 'sword' | 'staff' | 'bow' | 'axe' | 'pickaxe' | 'rod';

export interface GearTints {
  weapon?: TierId;
  shield?: TierId;
  helm?: TierId;
  body?: TierId;
  legs?: TierId;
  pickaxe?: TierId;
  /** A Magic Staff is wielded (glow colour of its crystal orb); replaces the sword. */
  staff?: string;
  /** A bow is wielded (wood / limb colour); replaces the sword and draws on ranged attacks. */
  bow?: string;
  /** Optional rune-inlay glow on the bow limbs (Magic Bow). */
  bowGlow?: string;
}

/** Named parts the animator knows how to move. */
export interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  head?: THREE.Object3D;
  /** World height (pre actor-scale) used for overhead HP bars. */
  height: number;
  /** Radius for the target ring. */
  radius: number;
  quadruped?: boolean;
  wings?: THREE.Object3D[];
  tools?: Partial<Record<ToolKind, THREE.Object3D>>;
  // ---- internals used by animateRig
  kind: 'humanoid' | 'quad' | 'wyrm';
  spine?: THREE.Group;
  chest?: THREE.Object3D;
  armL?: THREE.Group;
  armR?: THREE.Group;
  elbowL?: THREE.Group;
  elbowR?: THREE.Group;
  legL?: THREE.Group;
  legR?: THREE.Group;
  kneeL?: THREE.Group;
  kneeR?: THREE.Group;
  handR?: THREE.Group;
  legs?: THREE.Group[];
  legPhase?: number[];
  cape?: THREE.Object3D;
  tail?: THREE.Object3D;
  neck?: THREE.Object3D;
  jaw?: THREE.Object3D;
  hunch: number;
  robed?: boolean;
  twoHanded?: boolean;
  bird?: boolean;
  hasWeapon?: boolean;
  activeTool?: ToolKind | null;
  /** Glowing crystal orb at the tip of a wielded Magic Staff (pulses while casting). */
  orb?: THREE.Object3D;
  /** Wielded bow's animated string (nock point pulled back on a ranged attack). */
  bowRig?: BowRig;
  /** Current bow draw 0..1 (0 = relaxed). */
  bowDraw?: number;
}

/** Bow string halves + nocked arrow, re-oriented every frame from the nock position. */
export interface BowRig {
  top: THREE.Mesh;
  bottom: THREE.Mesh;
  arrow: THREE.Object3D;
  tipTop: THREE.Vector3;
  tipBottom: THREE.Vector3;
  /** Nock z at rest (string straight between the tips). */
  restZ: number;
}

export interface RigPose {
  /** Seconds since scene start. */
  t: number;
  dt: number;
  moving: boolean;
  /** Advances while walking. */
  walkPhase: number;
  /** Per-actor offset seconds. */
  idlePhase: number;
  /** -1 = none, else 0..1 progress of a melee swing (wind-up + strike). */
  attack: number;
  action: 'none' | 'chop' | 'mine' | 'fish';
  /** Seconds since the action started. */
  actionPhase: number;
  /** -1 / undefined = none, else 0..1 progress of a staff-raise spell cast. */
  cast?: number;
}

// ------------------------------------------------------------------ local geometry helpers

type P3 = [number, number, number];

const sph = (r: number) => sphere(r, 14, 10);
const cap = (r: number, len: number) => capsule(r, len, 4, 10);
const taper = (rt: number, rb: number, h: number, s = 10) => cyl(rt, rb, h, s);
const spike = (r: number, h: number) => cone(r, h, 8);

function partialSphere(r: number, thetaLen: number) {
  return cachedGeo(`ch:ps${r},${thetaLen}`, () => new THREE.SphereGeometry(r, 14, 8, 0, Math.PI * 2, 0, thetaLen));
}

function lathe(key: string, pts: [number, number][], seg = 12) {
  return cachedGeo(`ch:la:${key}`, () => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg));
}

function torus(r: number, tube: number, arc = Math.PI * 2) {
  return cachedGeo(`ch:to${r},${tube},${arc}`, () => new THREE.TorusGeometry(r, tube, 6, 16, arc));
}

function extrude(key: string, make: () => THREE.Shape, depth: number, bevel: number) {
  return cachedGeo(`ch:ex:${key}`, () => {
    const g = new THREE.ExtrudeGeometry(make(), { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 8 });
    g.translate(0, 0, -depth / 2);
    g.computeVertexNormals();
    return g;
  });
}

/** Smooth tube along a Catmull-Rom curve whose radius tapers from r0 to r1, with end caps. */
function taperTube(key: string, pts: P3[], r0: number, r1: number, seg = 12, radial = 8) {
  return cachedGeo(`ch:tt:${key}`, () => {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const frames = curve.computeFrenetFrames(seg, false);
    const pos: number[] = [];
    const idx: number[] = [];
    const ring = radial + 1;
    const rings: THREE.Vector3[][] = [];
    for (let i = 0; i <= seg; i++) {
      const u = i / seg;
      const P = curve.getPointAt(u);
      const N = frames.normals[i];
      const B = frames.binormals[i];
      const r = r0 + (r1 - r0) * u;
      const row: THREE.Vector3[] = [];
      for (let j = 0; j <= radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const v = new THREE.Vector3(P.x + r * (c * N.x + s * B.x), P.y + r * (c * N.y + s * B.y), P.z + r * (c * N.z + s * B.z));
        row.push(v);
        pos.push(v.x, v.y, v.z);
      }
      rings.push(row);
    }
    for (let i = 0; i < seg; i++)
      for (let j = 0; j < radial; j++) {
        const a = i * ring + j;
        const b = (i + 1) * ring + j;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    // caps (separate vertices so the sides keep smooth normals)
    const capAt = (i: number, start: boolean) => {
      const P = curve.getPointAt(i / seg);
      const c = pos.length / 3;
      pos.push(P.x, P.y, P.z);
      for (const v of rings[i]) pos.push(v.x, v.y, v.z);
      for (let j = 0; j < radial; j++) {
        if (start) idx.push(c, c + 2 + j, c + 1 + j);
        else idx.push(c, c + 1 + j, c + 2 + j);
      }
    };
    capAt(0, true);
    capAt(seg, false);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  });
}

const mirror = (pts: P3[]): P3[] => pts.map(([x, y, z]) => [-x, y, z]);

/** Mesh with optional non-uniform scale. */
function m(geo: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, sx = 1, sy = sx, sz = sx): THREE.Mesh {
  const o = mesh(geo, material, x, y, z);
  if (sx !== 1 || sy !== 1 || sz !== 1) o.scale.set(sx, sy, sz);
  return o;
}

const S = (c: string, rough = 0.8) => smat(c, { rough });
const metal = (c: string) => smat(c, { rough: 0.38, metal: 0.55 });
/**
 * Weathered forged-metal finish per tier: high metalness, mid roughness and (almost) no self-glow, so
 * high tiers read as dark, grounded metal (Rune slate-teal, Adamant forest-slate, Mithril steel-blue)
 * instead of bright plastic. Emissive stays ≤ 0.04 on every armour plate.
 */
export const ARMOR_FINISH: Record<TierId, { metal: number; rough: number; sheen: number }> = {
  bronze: { metal: 0.72, rough: 0.42, sheen: 0 },
  iron: { metal: 0.74, rough: 0.42, sheen: 0 },
  steel: { metal: 0.76, rough: 0.36, sheen: 0 },
  mithril: { metal: 0.78, rough: 0.38, sheen: 0.02 },
  adamant: { metal: 0.8, rough: 0.38, sheen: 0.03 },
  rune: { metal: 0.82, rough: 0.34, sheen: 0.04 },
};
const DEFAULT_FINISH = { metal: 0.74, rough: 0.4, sheen: 0 };
/** Forged armour plate for a tier colour (non-tier colours — NPC kit — get a plain weathered finish). */
export function armorMetal(c: string): THREE.MeshStandardMaterial {
  const tier = TIERS.find((t) => TIER_INFO[t].color === c);
  const f = tier ? ARMOR_FINISH[tier] : DEFAULT_FINISH;
  return f.sheen > 0 ? smat(c, { rough: f.rough, metal: f.metal, emissive: c, emissiveIntensity: f.sheen }) : smat(c, { rough: f.rough, metal: f.metal });
}
/** Dark gunmetal / charcoal trim (gorgets, rims, shield bosses) that grounds the plate colours. */
export const GUNMETAL = '#2b2f34';
const gunmetal = () => smat(GUNMETAL, { rough: 0.4, metal: 0.8 });
const cloth = (c: string) => smat(c, { rough: 0.92, side: THREE.DoubleSide });
const DARK = '#0b0806';
const WOOD = '#6a4a2a';
const GOLD = '#e0b03a';

function tierColor(t?: TierId) {
  return t ? TIER_INFO[t].color : undefined;
}

/** Characters cast soft shadows; unlit glows/transparent bits don't. */
function finalize(rig: Rig): Rig {
  rig.root.traverse((o) => {
    const mm = o as THREE.Mesh;
    if (!mm.isMesh) return;
    const mt = mm.material as THREE.Material;
    mm.castShadow = !(mt as THREE.MeshBasicMaterial).isMeshBasicMaterial && !mt.transparent;
  });
  return rig;
}

// ------------------------------------------------------------------ hand-held items (built along +y, grip at origin)

function holder(rotX = Math.PI / 2): THREE.Group {
  const h = new THREE.Group();
  h.rotation.x = rotX;
  h.position.y = -0.02;
  return h;
}

function swordGroup(color: string): THREE.Group {
  const g = holder();
  const blade = extrude('blade', () => {
    const s = new THREE.Shape();
    s.moveTo(-0.034, 0);
    s.lineTo(0.034, 0);
    s.lineTo(0.028, 0.6);
    s.lineTo(0, 0.7);
    s.lineTo(-0.028, 0.6);
    s.closePath();
    return s;
  }, 0.01, 0.007);
  g.add(m(blade, armorMetal(color), 0, 0.08, 0));
  g.add(m(taper(0.02, 0.022, 0.14), S('#3a2416'), 0, -0.01, 0));
  const guard = m(cap(0.022, 0.16), metal('#8a6a3a'), 0, 0.07, 0);
  guard.rotation.z = Math.PI / 2;
  g.add(guard, m(sph(0.03), metal('#8a6a3a'), 0, -0.09, 0));
  return g;
}

function scimitarGroup(color: string): THREE.Group {
  const g = holder();
  const blade = extrude('scimitar', () => {
    const s = new THREE.Shape();
    s.moveTo(-0.035, 0);
    s.quadraticCurveTo(-0.05, 0.36, 0.13, 0.62);
    s.quadraticCurveTo(0.08, 0.3, 0.035, 0);
    s.closePath();
    return s;
  }, 0.01, 0.006);
  g.add(m(blade, metal(color), 0, 0.07, 0));
  g.add(m(taper(0.02, 0.022, 0.14), S('#2a1a10'), 0, -0.01, 0));
  const guard = m(cap(0.02, 0.1), metal('#6a5a3a'), 0, 0.065, 0);
  guard.rotation.z = Math.PI / 2;
  g.add(guard);
  return g;
}

function clubGroup(): THREE.Group {
  const g = holder();
  g.add(m(taper(0.085, 0.035, 0.62), S(WOOD, 0.95), 0, 0.27, 0));
  g.add(m(sph(0.095), S('#5a3a1e', 0.95), 0, 0.58, 0));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const n = m(spike(0.018, 0.07), S('#3a3a3a', 0.5), Math.cos(a) * 0.09, 0.52 + (i % 2) * 0.08, Math.sin(a) * 0.09);
    n.rotation.z = -Math.cos(a) * 1.3;
    n.rotation.x = Math.sin(a) * 1.3;
    g.add(n);
  }
  return g;
}

function staffGroup(glow: string): THREE.Group {
  const g = holder(0.25);
  g.add(m(taper(0.024, 0.032, 1.6), S('#3a2a1a', 0.9), 0, 0.4, 0));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const p = m(spike(0.02, 0.16), S('#2a1a10', 0.9), Math.cos(a) * 0.06, 1.24, Math.sin(a) * 0.06);
    p.rotation.z = -Math.cos(a) * 0.5;
    p.rotation.x = Math.sin(a) * 0.5;
    g.add(p);
  }
  g.add(m(sph(0.075), basic(glow), 0, 1.3, 0));
  g.add(m(sph(0.13), basic(glow, 0.28), 0, 1.3, 0));
  return g;
}

/** Gnarled wooden walking staff (Elder Rowan). */
function walkingStaffGroup(): THREE.Group {
  const g = holder(0.12);
  g.add(m(taperTube('walkStaff', [[0, -0.55, 0], [0.02, 0, 0.01], [-0.02, 0.6, 0], [0.04, 1.05, 0.02], [0.12, 1.18, 0]], 0.03, 0.022, 14, 7), S('#6a4a26', 0.95)));
  g.add(m(sph(0.05), S('#4a3418', 0.9), 0.1, 1.18, 0));
  return g;
}

/**
 * Sculpted Magic Staff for the hero: slightly bent shaft with metal bands, three claw prongs
 * gripping a faceted crystal and a soft additive halo. `orb` is returned for the cast pulse.
 */
export function magicStaffGroup(glow: string): { group: THREE.Group; orb: THREE.Object3D } {
  const g = holder(0.35);
  const wood = S('#5a3a1e', 0.85);
  g.add(m(taperTube('magicStaff', [[0, -0.42, 0], [0.01, 0.1, 0], [-0.015, 0.6, 0.01], [0, 1.02, 0]], 0.026, 0.032, 14, 8), wood));
  for (const y of [-0.05, 0.55, 0.95]) g.add(m(torus(0.034, 0.011), metal(GOLD), 0, y, 0).rotateX(Math.PI / 2));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const prong = m(taperTube('staffProng', [[0, 0, 0], [0.05, 0.08, 0], [0.035, 0.17, 0]], 0.014, 0.004, 6, 5), metal(GOLD), 0, 1.0, 0);
    prong.rotation.y = a;
    g.add(prong);
  }
  const orb = new THREE.Group();
  orb.position.y = 1.13;
  const crystal = cachedGeo('ch:staffCrystal', () => new THREE.OctahedronGeometry(0.07, 0));
  orb.add(m(crystal, smat(glow, { rough: 0.15, metal: 0.1, emissive: glow, emissiveIntensity: 1.6 }), 0, 0, 0, 1, 1.4, 1));
  orb.add(m(sph(0.12), basic(glow, 0.3)));
  orb.add(m(sph(0.18), basic(glow, 0.12)));
  g.add(orb);
  return { group: g, orb };
}

/**
 * Sculpted recurve bow (built along +y, grip at the origin, limbs curving back towards the archer at
 * -z): tinted wooden limbs, leather grip wrap, gunmetal tip caps, an animated two-part string and a
 * nocked arrow shown while drawing. `bowGlow` adds a thin rune inlay along the limbs (Magic Bow).
 */
export function bowGroup(color: string, bowGlow?: string): { group: THREE.Group; rig: BowRig } {
  const g = holder(0);
  const limb = smat(color, { rough: 0.62, metal: 0.05 });
  const upper: P3[] = [[0, 0.06, 0.03], [0, 0.3, 0.01], [0, 0.5, -0.07], [0, 0.6, -0.14]];
  const lower: P3[] = upper.map(([x, y, z]) => [x, -y, z]);
  g.add(m(taperTube('bowLimbU', upper, 0.027, 0.011, 12, 7), limb));
  g.add(m(taperTube('bowLimbL', lower, 0.027, 0.011, 12, 7), limb));
  g.add(m(cap(0.033, 0.13), S('#3a2416', 0.9), 0, 0, 0.025)); // leather grip
  for (const y of [-0.075, 0.075]) g.add(m(torus(0.034, 0.008), gunmetal(), 0, y, 0.025).rotateX(Math.PI / 2));
  for (const y of [0.6, -0.6]) g.add(m(sph(0.018), gunmetal(), 0, y, -0.14));
  if (bowGlow) {
    const inlay = basic(bowGlow, 0.85);
    g.add(m(taperTube('bowInlayU', upper.slice(0, 3).map(([x, y, z]) => [x, y, z + 0.024] as P3), 0.006, 0.004, 8, 4), inlay));
    g.add(m(taperTube('bowInlayL', lower.slice(0, 3).map(([x, y, z]) => [x, y, z + 0.024] as P3), 0.006, 0.004, 8, 4), inlay));
  }
  const strGeo = cachedGeo('ch:bowString', () => new THREE.CylinderGeometry(1, 1, 1, 4, 1).translate(0, 0.5, 0));
  const strMat = S('#e8e0c8', 0.6);
  const top = m(strGeo, strMat);
  const bottom = m(strGeo, strMat);
  g.add(top, bottom);
  // nocked arrow: shaft along +z (towards the target) from the nock, steel head, three fletchings
  const arrow = new THREE.Group();
  arrow.add(m(taper(0.008, 0.008, 0.66, 5), S('#8a6a42', 0.8), 0, 0, 0.33).rotateX(Math.PI / 2));
  arrow.add(m(spike(0.022, 0.07), gunmetal(), 0, 0, 0.69).rotateX(Math.PI / 2));
  for (let i = 0; i < 3; i++) {
    const f = m(box(0.004, 0.035, 0.09), S('#e8e4dc', 0.9), 0, 0, 0.06);
    f.rotation.z = (i / 3) * Math.PI * 2;
    f.position.set(Math.sin(f.rotation.z) * -0.016, Math.cos(f.rotation.z) * 0.016, 0.06);
    arrow.add(f);
  }
  arrow.visible = false;
  g.add(arrow);
  const rig: BowRig = { top, bottom, arrow, tipTop: new THREE.Vector3(0, 0.6, -0.14), tipBottom: new THREE.Vector3(0, -0.6, -0.14), restZ: -0.14 };
  poseBow(g, rig, 0, 0);
  return { group: g, rig };
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

/** Pose a bow: `raise` 0..1 tilts it from hanging at the side to upright at full aim; `draw` pulls the string. */
function poseBow(holderGroup: THREE.Object3D, b: BowRig, raise: number, draw: number) {
  holderGroup.rotation.x = raise * (Math.PI / 2);
  const nockZ = b.restZ - 0.32 * draw;
  for (const [seg, tip] of [[b.top, b.tipTop], [b.bottom, b.tipBottom]] as const) {
    tmpA.set(0, 0, nockZ).sub(tip);
    const len = tmpA.length();
    seg.position.copy(tip);
    seg.quaternion.setFromUnitVectors(UP, tmpB.copy(tmpA).normalize());
    seg.scale.set(0.0045, len, 0.0045);
  }
  b.arrow.visible = draw > 0.02;
  b.arrow.position.set(0, 0, nockZ);
}

function hammerGroup(color: string): THREE.Group {
  const g = holder(0.55);
  g.add(m(taper(0.03, 0.036, 1.35), S('#4a2e16', 0.9), 0, 0.45, 0));
  const head = m(cap(0.16, 0.3), metal(color), 0, 1.1, 0);
  head.rotation.z = Math.PI / 2;
  g.add(head);
  for (const x of [-0.12, 0.12]) {
    const band = m(torus(0.165, 0.025), metal(GOLD), x, 1.1, 0);
    band.rotation.y = Math.PI / 2;
    g.add(band);
  }
  g.add(m(spike(0.06, 0.2), metal(GOLD), 0, 1.33, 0));
  return g;
}

function axeGroup(): THREE.Group {
  const g = holder();
  g.add(m(taper(0.022, 0.028, 0.8), S(WOOD, 0.9), 0, 0.3, 0));
  const head = extrude('axehead', () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0.06);
    s.lineTo(0.09, 0.1);
    s.quadraticCurveTo(0.22, 0, 0.09, -0.12);
    s.lineTo(0, -0.07);
    s.closePath();
    return s;
  }, 0.025, 0.01);
  g.add(m(head, metal('#9a9ea4'), 0.02, 0.6, 0));
  g.add(m(sph(0.035), metal('#6a6e74'), 0, 0.6, 0, 1, 1.4, 1));
  return g;
}

function pickaxeGroup(color: string): THREE.Group {
  const g = holder();
  g.add(m(taper(0.022, 0.028, 0.8), S(WOOD, 0.9), 0, 0.3, 0));
  const right: P3[] = [[0, 0, 0], [0.15, -0.015, 0], [0.31, -0.1, 0]];
  g.add(m(taperTube('pickR', right, 0.038, 0.006, 8, 8), metal(color), 0, 0.67, 0));
  g.add(m(taperTube('pickL', mirror(right), 0.038, 0.006, 8, 8), metal(color), 0, 0.67, 0));
  g.add(m(sph(0.045), metal(color), 0, 0.67, 0, 1, 1.2, 1));
  return g;
}

function rodGroup(): THREE.Group {
  const g = holder();
  g.add(m(taper(0.006, 0.02, 1.6), S('#7a5a32', 0.7), 0, 0.7, 0));
  g.add(m(taper(0.026, 0.026, 0.22), S('#c8a070', 1), 0, 0.02, 0));
  const reel = m(cyl(0.035, 0.035, 0.03, 10), metal('#8a8a8a'), 0.045, 0.14, 0);
  reel.rotation.z = Math.PI / 2;
  g.add(reel);
  const line: P3[] = [[0, 1.5, 0], [0, 1.35, 0.25], [0, 1.0, 0.42]];
  g.add(m(taperTube('line', line, 0.004, 0.004, 6, 4), S('#e8e8e8', 0.5), 0, 0, 0));
  g.add(m(sph(0.03), S('#d03020', 0.5), 0, 1.0, 0.42));
  return g;
}

function kiteShield(color: string, trim = GUNMETAL): THREE.Group {
  const g = new THREE.Group();
  const geo = extrude('kite', () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0.3);
    s.quadraticCurveTo(0.2, 0.28, 0.21, 0.14);
    s.quadraticCurveTo(0.2, -0.06, 0, -0.32);
    s.quadraticCurveTo(-0.2, -0.06, -0.21, 0.14);
    s.quadraticCurveTo(-0.2, 0.28, 0, 0.3);
    return s;
  }, 0.03, 0.016);
  g.add(m(geo, armorMetal(color)));
  g.add(m(sph(0.045), metal(trim), 0, 0.06, 0.03, 1, 1, 0.6));
  g.add(m(box(0.03, 0.42, 0.02), metal(trim), 0, 0, 0.026));
  g.rotation.y = -Math.PI / 2;
  return g;
}

// ------------------------------------------------------------------ wings

function batWing(color: string, boneColor: string, span: number, side: 1 | -1): THREE.Group {
  const pivot = new THREE.Group();
  const s = span;
  const membrane = cachedGeo(`ch:wing${s}`, () => {
    const sh = new THREE.Shape();
    sh.moveTo(0, 0.08 * s);
    sh.quadraticCurveTo(0.45 * s, 0.5 * s, s, 0.35 * s);
    sh.quadraticCurveTo(0.82 * s, 0.12 * s, 0.72 * s, -0.12 * s);
    sh.quadraticCurveTo(0.58 * s, 0.04 * s, 0.45 * s, -0.2 * s);
    sh.quadraticCurveTo(0.3 * s, -0.02 * s, 0.18 * s, -0.18 * s);
    sh.quadraticCurveTo(0.1 * s, -0.02 * s, 0, -0.08 * s);
    sh.closePath();
    return new THREE.ShapeGeometry(sh, 6);
  });
  pivot.add(m(membrane, smat(color, { rough: 0.85, side: THREE.DoubleSide })));
  const bone = S(boneColor, 0.6);
  pivot.add(m(taperTube(`wbone${s}`, [[0, 0.08 * s, 0], [0.45 * s, 0.42 * s, 0], [s, 0.35 * s, 0]], 0.045 * Math.min(1.5, s), 0.01, 10, 6), bone));
  pivot.add(m(taperTube(`wf1${s}`, [[0.42 * s, 0.4 * s, 0], [0.6 * s, 0.1 * s, 0], [0.72 * s, -0.12 * s, 0]], 0.02 * Math.min(1.5, s), 0.006, 6, 5), bone));
  pivot.add(m(taperTube(`wf2${s}`, [[0.38 * s, 0.38 * s, 0], [0.42 * s, 0.05 * s, 0], [0.45 * s, -0.2 * s, 0]], 0.02 * Math.min(1.5, s), 0.006, 6, 5), bone));
  pivot.add(m(spike(0.03 * s, 0.12 * s), S('#1a0a06', 0.5), 0.47 * s, 0.47 * s, 0));
  if (side < 0) pivot.scale.x = -1;
  pivot.userData.side = side;
  return pivot;
}

// ------------------------------------------------------------------ humanoid

export interface HumanOpts {
  skin: string;
  tunic: string;
  pants: string;
  boots?: string;
  hair?: string;
  beard?: string;
  armor?: string;
  armorLegs?: string;
  helm?: { color: string; kind: 'full' | 'iron' | 'spiked'; crest?: string };
  cape?: string;
  shield?: string;
  weapon?: { kind: 'sword' | 'club' | 'staff' | 'hammer' | 'scimitar' | 'walking'; color?: string; glow?: string };
  ears?: boolean;
  robe?: string;
  hat?: string;
  crown?: boolean;
  horns?: boolean;
  wings?: string;
  tail?: string;
  bony?: boolean;
  eyeGlow?: string;
  hunch?: number;
  bulk?: number;
  loincloth?: string;
  mask?: boolean;
  belly?: boolean;
  rootScale?: number;
}

const TORSO: [number, number][] = [[0, -0.1], [0.19, -0.1], [0.21, 0], [0.205, 0.14], [0.235, 0.3], [0.245, 0.4], [0.2, 0.5], [0.1, 0.56], [0, 0.57]];

export function buildHumanoid(o: HumanOpts): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const bulk = o.bulk ?? 1;
  const bony = !!o.bony;
  const skin = S(o.skin, 0.7);
  const bone = S(o.skin, 0.6);
  const legMat = o.armorLegs ? armorMetal(o.armorLegs) : S(o.pants, 0.9);
  const bootMat = S(o.boots ?? '#3a2a1c', 0.85);
  const hipY = 0.92;
  const limbR = 0.075 * bulk;

  // ---- legs (hip pivot + knee pivot)
  const makeLeg = (side: number) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.11 * Math.max(1, bulk * 0.92), hipY, 0);
    const knee = new THREE.Group();
    knee.position.y = -0.44;
    leg.add(knee);
    if (bony) {
      leg.add(m(cap(0.03, 0.34), bone, 0, -0.22, 0));
      knee.add(m(sph(0.045), bone));
      knee.add(m(cap(0.027, 0.32), bone, 0, -0.21, 0));
      knee.add(m(sph(0.05), bone, 0, -0.42, 0.04, 1, 0.55, 1.7));
    } else {
      leg.add(m(cap(limbR * 1.12, 0.3), legMat, 0, -0.21, 0));
      knee.add(m(sph(limbR * 1.04), legMat));
      if (o.armorLegs) knee.add(m(sph(limbR * 1.1), legMat, 0, 0.01, limbR * 0.55, 1, 1, 0.6)); // knee guard
      knee.add(m(cap(limbR, 0.27), legMat, 0, -0.2, 0));
      knee.add(m(taper(limbR * 1.22, limbR * 1.12, 0.12), bootMat, 0, -0.33, 0));
      knee.add(m(sph(0.09), bootMat, 0, -0.42, 0.04, 1, 0.6, 1.5));
    }
    body.add(leg);
    return { leg, knee };
  };
  const L = makeLeg(-1);
  const R = makeLeg(1);

  // pelvis
  if (bony) {
    body.add(m(sph(0.11), bone, 0, 0.93, 0, 1.3, 0.6, 0.8));
  } else {
    body.add(m(sph(0.2), legMat, 0, 0.9, 0, 1.08 * bulk, 0.55, 0.78 * bulk));
  }
  if (o.loincloth) {
    const lc = cloth(o.loincloth);
    body.add(m(lathe('loin', [[0.27, -0.27], [0.24, -0.12], [0.21, 0.02]], 10), lc, 0, 0.95, 0, bulk, 1, 0.8 * bulk));
    body.add(m(box(0.16, 0.26, 0.02), lc, 0, 0.78, 0.2 * bulk));
  }
  let robed = false;
  if (o.robe) {
    robed = true;
    body.add(m(lathe('robe', [[0.44, -0.93], [0.36, -0.55], [0.26, -0.15], [0.21, 0.06]], 14), cloth(o.robe), 0, 0.95, 0, bulk, 1, 0.92 * bulk));
  }

  // ---- spine / torso
  const spine = new THREE.Group();
  spine.position.y = 0.95;
  body.add(spine);
  const chest = new THREE.Group();
  spine.add(chest);
  const torsoMat = o.armor ? armorMetal(o.armor) : o.robe ? S(o.robe, 0.9) : S(o.tunic, 0.85);
  if (bony) {
    chest.add(m(cap(0.03, 0.5), bone, 0, 0.24, -0.06)); // spine column
    for (let i = 0; i < 4; i++) {
      const rib = m(torus(0.13 - i * 0.012, 0.018, Math.PI * 1.5), bone, 0, 0.2 + i * 0.075, 0.0, 1.05, 1, 1);
      rib.rotation.x = Math.PI / 2;
      rib.rotation.z = Math.PI * 0.75; // gap centred at the front (sternum)
      chest.add(rib);
    }
    chest.add(m(cap(0.025, 0.42), bone, 0, 0.46, 0, 1, 1, 1).rotateZ(Math.PI / 2)); // collarbone
  } else {
    chest.add(m(lathe('torso', TORSO), torsoMat, 0, 0, 0, bulk, 1, 0.72 * bulk));
    if (!o.armor && !o.robe && o.tunic !== o.skin) {
      // tunic hem + collar
      chest.add(m(lathe('hem', [[0.25, -0.22], [0.22, -0.05], [0.205, 0.02]], 12), cloth(o.tunic), 0, 0, 0, bulk, 1, 0.74 * bulk));
      chest.add(m(torus(0.1, 0.025), S(o.tunic, 0.9), 0, 0.53, 0, 1, 0.75, 1).rotateX(Math.PI / 2));
    }
    if (o.armor) {
      // plate ridge, chest plate & gold-trimmed gorget
      chest.add(m(box(0.025, 0.42, 0.02), armorMetal(o.armor), 0, 0.25, 0.18 * bulk));
      chest.add(m(sph(0.16), armorMetal(o.armor), 0, 0.34, 0.08 * bulk, 1.35 * bulk, 0.9, 0.62));
      chest.add(m(torus(0.11, 0.028), gunmetal(), 0, 0.53, 0, 1, 0.75, 1).rotateX(Math.PI / 2));
      // charcoal plate seams across the chest and a dark rim at the waist
      chest.add(m(torus(0.215, 0.014), gunmetal(), 0, 0.1, 0, bulk, 0.72 * bulk, 1).rotateX(Math.PI / 2));
    }
    const belt = m(torus(0.205, 0.03), S('#4a3220', 0.7), 0, 0, 0, bulk, 0.72 * bulk, 1);
    belt.rotation.x = Math.PI / 2;
    chest.add(belt, m(box(0.07, 0.06, 0.02), metal(GOLD), 0, 0, 0.155 * bulk));
    if (bulk >= 1.2 && !o.armor) {
      // muscle definition: pecs + abs
      for (const x of [-0.1, 0.1]) chest.add(m(sph(0.11), skin, x * bulk, 0.36, 0.1 * bulk, 1.1, 0.75, 0.6));
      for (let i = 0; i < 3; i++) for (const x of [-0.05, 0.05]) chest.add(m(sph(0.045), skin, x * bulk, 0.08 + i * 0.075, 0.13 * bulk, 1, 0.8, 0.6));
    }
    if (o.belly) chest.add(m(sph(0.2), torsoMat, 0, 0.16, 0.08, 1.1 * bulk, 1, 0.9));
  }

  // ---- arms (shoulder pivot, elbow pivot, hand)
  const shoulderX = (bony ? 0.2 : 0.27) * bulk;
  const armMat = o.armor ? armorMetal(o.armor) : o.robe ? S(o.robe, 0.9) : S(o.tunic, 0.85);
  const makeArm = (side: number) => {
    const arm = new THREE.Group();
    arm.position.set(side * shoulderX, 0.45, 0);
    spine.add(arm);
    const elbow = new THREE.Group();
    elbow.position.y = -0.29;
    arm.add(elbow);
    const hand = new THREE.Group();
    hand.position.y = -0.29;
    elbow.add(hand);
    if (bony) {
      arm.add(m(sph(0.045), bone), m(cap(0.026, 0.22), bone, 0, -0.14, 0));
      elbow.add(m(sph(0.035), bone), m(cap(0.022, 0.2), bone, 0, -0.14, 0));
      hand.add(m(sph(0.045), bone, 0, -0.01, 0, 1, 1.2, 0.7));
    } else {
      arm.add(m(sph(0.088 * bulk), armMat));
      if (o.armor) arm.add(m(partialSphere(0.13, Math.PI * 0.5), armMat, side * 0.02, 0.03, 0, 1.05 * bulk, 0.8, 1.05 * bulk)); // pauldron
      arm.add(m(cap(0.064 * bulk, 0.17), armMat, 0, -0.14, 0));
      elbow.add(m(sph(0.058 * bulk), o.armor ? armMat : o.robe ? armMat : skin));
      if (o.robe) elbow.add(m(taper(0.07 * bulk, 0.11 * bulk, 0.24), cloth(o.robe), 0, -0.13, 0));
      else elbow.add(m(cap(0.056 * bulk, 0.16), o.armor ? armMat : skin, 0, -0.14, 0));
      hand.add(m(sph(0.06 * bulk), skin, 0, -0.02, 0, 1, 1.1, 0.85));
      if (o.horns) for (const x of [-0.03, 0, 0.03]) hand.add(m(spike(0.012, 0.06), S(DARK, 0.4), x, -0.09, 0.02).rotateX(Math.PI));
    }
    return { arm, elbow, hand };
  };
  const AR = makeArm(1);
  const AL = makeArm(-1);

  // ---- neck & head
  spine.add(m(taper(0.055 * bulk, 0.068 * bulk, 0.14), bony ? bone : skin, 0, 0.6, 0));
  const head = new THREE.Group();
  head.position.y = 0.77;
  spine.add(head);
  if (bony) {
    head.add(m(sph(0.15), bone, 0, 0.02, 0, 1, 1.05, 1.08));
    head.add(m(sph(0.1), bone, 0, -0.1, 0.04, 1, 0.55, 1));
    for (const x of [-0.055, 0.055]) {
      head.add(m(sph(0.042), basic(DARK), x, 0.01, 0.13, 1, 1, 0.5));
      if (o.eyeGlow) head.add(m(sph(0.016), basic(o.eyeGlow), x, 0.01, 0.145));
    }
    head.add(m(spike(0.022, 0.05), basic(DARK), 0, -0.05, 0.15).rotateX(Math.PI));
    for (let i = -2; i <= 2; i++) head.add(m(box(0.018, 0.025, 0.01), S('#f0ead8', 0.5), i * 0.022, -0.1, 0.13));
  } else {
    head.add(m(sph(0.17), skin, 0, 0, 0, 1, 1.08, 1));
    const eyeX = 0.062;
    for (const x of [-eyeX, eyeX]) {
      if (o.eyeGlow) {
        head.add(m(sph(0.028), basic(o.eyeGlow), x, 0.02, 0.145, 1, 0.8, 0.6));
      } else {
        head.add(m(sph(0.028), S('#f4efe6', 0.4), x, 0.02, 0.143, 1, 1, 0.6));
        head.add(m(sph(0.015), S('#1a1410', 0.3), x, 0.02, 0.16));
      }
      // brow
      head.add(m(cap(0.012, 0.05), S(o.hair ?? '#3a2a1a', 0.9), x, 0.07, 0.15).rotateZ(Math.PI / 2 + (x > 0 ? -0.15 : 0.15) * (o.ears || o.horns ? -2 : 1)));
    }
    if (o.ears) {
      const nose = m(spike(0.035, 0.12), skin, 0, -0.03, 0.17);
      nose.rotation.x = Math.PI / 2 + 0.35;
      head.add(nose);
      for (const side of [-1, 1]) {
        const ear = m(spike(0.055, 0.3), skin, side * 0.2, 0.04, -0.01);
        ear.rotation.z = side * (-Math.PI / 2 + 0.38);
        ear.rotation.y = side * 0.25;
        head.add(ear);
      }
      head.add(m(box(0.1, 0.012, 0.01), S(DARK), 0, -0.09, 0.155)); // grim mouth
      for (const x of [-0.035, 0.035]) head.add(m(spike(0.01, 0.035), S('#f0ead8', 0.5), x, -0.075, 0.158));
    } else {
      head.add(m(sph(0.032), skin, 0, -0.02, 0.165, 1, 1, 0.9));
      for (const side of [-1, 1]) head.add(m(sph(0.04), skin, side * 0.165, 0, 0, 0.5, 1, 0.8));
      head.add(m(cap(0.01, 0.05), S('#8a4a3a', 0.6), 0, -0.085, 0.152).rotateZ(Math.PI / 2));
    }
    if (o.hair && !o.helm && !o.hat) {
      const hm = S(o.hair, 0.95);
      head.add(m(partialSphere(0.182, Math.PI * 0.52), hm, 0, 0.025, -0.012));
      head.add(m(sph(0.17), hm, 0, -0.02, -0.06, 1.02, 0.9, 0.72));
    }
    if (o.beard) {
      const bm = S(o.beard, 0.95);
      head.add(m(sph(0.12), bm, 0, -0.13, 0.08, 1.05, 1.1, 0.75));
      head.add(m(spike(0.08, 0.2), bm, 0, -0.28, 0.08).rotateX(Math.PI));
    }
    if (o.horns) {
      const horn: P3[] = [[0, 0, 0], [0.07, 0.12, -0.02], [0.06, 0.25, -0.1], [-0.01, 0.32, -0.21]];
      head.add(m(taperTube('hornR', horn, 0.045, 0.004, 10, 8), S('#1a100c', 0.45), 0.1, 0.1, 0.02));
      head.add(m(taperTube('hornL', mirror(horn), 0.045, 0.004, 10, 8), S('#1a100c', 0.45), -0.1, 0.1, 0.02));
    }
    if (o.mask) {
      const bm = S('#e6dcc4', 0.6);
      head.add(m(partialSphere(0.18, Math.PI * 0.62), bm, 0, 0, 0.03, 1, 1.05, 1).rotateX(Math.PI / 2));
      for (const x of [-0.06, 0.06]) head.add(m(sph(0.03), basic(o.eyeGlow ?? '#50ff80'), x, 0.02, 0.19, 1, 0.8, 0.5));
      const fc = ['#c83a2a', '#e8c040', '#3a8ac8'];
      for (let i = 0; i < 3; i++) {
        const f = m(sph(0.05), S(fc[i], 0.9), (i - 1) * 0.08, 0.24, -0.05, 0.35, 1.8, 0.2);
        f.rotation.z = (1 - i) * 0.4;
        head.add(f);
      }
    }
  }
  if (o.helm) {
    const hm = armorMetal(o.helm.color);
    if (o.helm.kind === 'iron') {
      head.add(m(partialSphere(0.19, Math.PI * 0.5), hm, 0, 0.02, 0));
      head.add(m(torus(0.19, 0.02), hm, 0, 0.02, 0).rotateX(Math.PI / 2));
      head.add(m(box(0.03, 0.14, 0.02), hm, 0, -0.03, 0.19));
    } else {
      head.add(m(partialSphere(0.2, Math.PI * 0.64), hm, 0, 0.0, 0));
      head.add(m(cyl(0.198, 0.19, 0.17, 14), hm, 0, -0.07, 0));
      head.add(m(torus(0.197, 0.014), gunmetal(), 0, -0.155, 0).rotateX(Math.PI / 2)); // dark forged rim
      head.add(m(box(0.24, 0.022, 0.02), basic(DARK), 0, 0.02, 0.196));
      head.add(m(box(0.03, 0.15, 0.025), hm, 0, -0.06, 0.2));
      if (o.helm.crest) head.add(m(sph(0.08), S(o.helm.crest, 0.6), 0, 0.2, -0.02, 0.25, 0.7, 1.6));
      if (o.helm.kind === 'spiked') {
        for (const side of [-1, 1]) {
          const h = m(spike(0.04, 0.22), hm, side * 0.17, 0.14, 0);
          h.rotation.z = -side * 0.7;
          head.add(h);
        }
      }
    }
  }
  if (o.hat) {
    const hm = S(o.hat, 0.9);
    head.add(m(cyl(0.38, 0.38, 0.025, 18), hm, 0, 0.1, 0));
    head.add(m(lathe('hat', [[0.2, 0], [0.17, 0.2], [0.11, 0.42], [0.05, 0.58], [0.0, 0.64]], 12), hm, 0, 0.1, 0));
    const tip = m(spike(0.05, 0.24), hm, 0, 0.74, -0.07);
    tip.rotation.x = -0.9;
    head.add(tip);
    head.add(m(torus(0.19, 0.022), S('#8a6a3a', 0.6), 0, 0.13, 0).rotateX(Math.PI / 2));
  }
  if (o.crown) {
    const g = metal(GOLD);
    head.add(m(cyl(0.165, 0.155, 0.09, 14), g, 0, 0.16, 0));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      head.add(m(spike(0.035, 0.12), g, Math.sin(a) * 0.15, 0.26, Math.cos(a) * 0.15));
      head.add(m(sph(0.022), basic(i % 2 ? '#3a8ae0' : '#e03050'), Math.sin(a) * 0.162, 0.16, Math.cos(a) * 0.162));
    }
  }

  // ---- cape, wings, tail
  let capeObj: THREE.Object3D | undefined;
  if (o.cape) {
    const c = new THREE.Group();
    c.position.set(0, 0.5, -0.02);
    const geo = cachedGeo('ch:cape', () => {
      const g = new THREE.CylinderGeometry(0.2, 0.36, 0.95, 10, 3, true, Math.PI - 0.95, 1.9);
      g.translate(0, -0.475, 0);
      return g;
    });
    c.add(m(geo, cloth(o.cape), 0, 0, 0, bulk, 1, bulk));
    for (const x of [-0.14, 0.14]) c.add(m(sph(0.03), metal(GOLD), x * bulk, -0.02, 0.06));
    spine.add(c);
    capeObj = c;
  }
  let wings: THREE.Object3D[] | undefined;
  if (o.wings) {
    const wl = batWing(o.wings, '#2a0a06', 0.95, -1);
    const wr = batWing(o.wings, '#2a0a06', 0.95, 1);
    wl.position.set(-0.1, 0.42, -0.14 * bulk);
    wr.position.set(0.1, 0.42, -0.14 * bulk);
    spine.add(wl, wr);
    wings = [wl, wr];
  }
  let tail: THREE.Object3D | undefined;
  if (o.tail) {
    const t = new THREE.Group();
    t.position.set(0, 0.92, -0.16);
    const pts: P3[] = [[0, 0, 0], [0, -0.2, -0.2], [0.08, -0.45, -0.38], [0.05, -0.55, -0.65]];
    t.add(m(taperTube('demonTail', pts, 0.05, 0.015, 12, 8), S(o.tail, 0.7)));
    const tip = m(spike(0.07, 0.16), S('#1a0a06', 0.5), 0.05, -0.56, -0.7);
    tip.rotation.x = -Math.PI / 2;
    t.add(tip);
    body.add(t);
    tail = t;
  }

  // ---- monster weapons / shields
  let twoHanded = false;
  if (o.weapon) {
    const w = o.weapon;
    const grp =
      w.kind === 'sword' ? swordGroup(w.color ?? '#9a9a9a')
      : w.kind === 'scimitar' ? scimitarGroup(w.color ?? '#c8ccd0')
      : w.kind === 'club' ? clubGroup()
      : w.kind === 'staff' ? staffGroup(w.glow ?? '#a070ff')
      : w.kind === 'walking' ? walkingStaffGroup()
      : hammerGroup(w.color ?? '#9a9aa0');
    twoHanded = w.kind === 'staff' || w.kind === 'hammer';
    AR.hand.add(grp);
  }
  if (o.shield) {
    const sh = kiteShield(o.shield);
    sh.position.set(-0.08, -0.15, 0.03);
    AL.elbow.add(sh);
  }

  if (o.rootScale) root.scale.setScalar(o.rootScale);
  const rs = o.rootScale ?? 1;
  const height = (o.hat ? 2.35 : o.crown ? 2.0 : 1.92) * rs;
  return finalize({
    root, body, head, height, radius: (o.wings ? 0.6 : 0.5) * bulk * rs, kind: 'humanoid',
    spine, chest, armL: AL.arm, armR: AR.arm, elbowL: AL.elbow, elbowR: AR.elbow, legL: L.leg, legR: R.leg, kneeL: L.knee, kneeR: R.knee,
    handR: AR.hand, cape: capeObj, wings, tail, hunch: o.hunch ?? 0, robed, twoHanded, hasWeapon: !!o.weapon,
  });
}

// ------------------------------------------------------------------ adventurer (player & PQ allies)

export function buildAdventurer(gear: GearTints, palette: { shirt?: string; hair?: string; pants?: string; cape?: string } = {}): Rig {
  const tierIdx = gear.helm ? TIERS.indexOf(gear.helm) : -1;
  const rig = buildHumanoid({
    skin: '#e0b48c',
    tunic: palette.shirt ?? '#3a5a8a',
    pants: palette.pants ?? '#4a3a2a',
    hair: palette.hair ?? '#5a3a1a',
    armor: tierColor(gear.body),
    armorLegs: tierColor(gear.legs),
    helm: gear.helm ? { color: TIER_INFO[gear.helm].color, kind: 'full', crest: tierIdx >= 3 ? '#b83227' : undefined } : undefined,
    shield: tierColor(gear.shield),
    cape: palette.cape ?? '#8b1e1e',
  });
  const hand = rig.handR!;
  const tools: Partial<Record<ToolKind, THREE.Object3D>> = {
    axe: axeGroup(),
    pickaxe: pickaxeGroup(tierColor(gear.pickaxe) ?? TIER_INFO.bronze.color),
    rod: rodGroup(),
  };
  if (gear.staff) {
    const staff = magicStaffGroup(gear.staff);
    tools.staff = staff.group;
    rig.orb = staff.orb;
  } else if (gear.bow) {
    const bow = bowGroup(gear.bow, gear.bowGlow);
    tools.bow = bow.group;
    rig.bowRig = bow.rig;
    rig.bowDraw = 0;
  } else if (gear.weapon) tools.sword = swordGroup(TIER_INFO[gear.weapon].color);
  for (const t of Object.values(tools)) if (t) hand.add(t);
  rig.tools = tools;
  rig.hasWeapon = !!gear.weapon || !!gear.staff || !!gear.bow;
  finalize(rig);
  showTool(rig, null);
  return rig;
}

/** Show exactly one hand tool (null = the wielded staff / bow / sword, else an empty hand). */
export function showTool(rig: Rig, kind: ToolKind | null): void {
  if (!rig.tools) return;
  const want: ToolKind | null = kind ?? (rig.tools.staff ? 'staff' : rig.tools.bow ? 'bow' : rig.tools.sword ? 'sword' : null);
  for (const [k, obj] of Object.entries(rig.tools) as [ToolKind, THREE.Object3D | undefined][]) if (obj) obj.visible = k === want;
  rig.activeTool = want;
}

// ------------------------------------------------------------------ quadrupeds & birds

function quadLeg(x: number, y: number, z: number, r: number, len: number, legMat: THREE.Material, hoof?: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.add(m(sph(r * 1.25), legMat, 0, -0.02, 0));
  g.add(m(cap(r, Math.max(0.01, len - 2 * r - 0.05)), legMat, 0, -len / 2 + 0.03, 0));
  if (hoof) g.add(m(taper(r * 1.05, r * 1.2, 0.1), hoof, 0, -len + 0.05, 0));
  else g.add(m(sph(r * 1.1), legMat, 0, -len + r * 0.6, 0.02, 1, 0.6, 1.3));
  return g;
}

// 4-beat walk: LH 0, LF π/2, RH π, RF 3π/2 (order: FL, FR, BL, BR)
const FOUR_BEAT = [Math.PI / 2, (3 * Math.PI) / 2, 0, Math.PI];

function buildChicken(color: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const chest = new THREE.Group();
  body.add(chest);
  const feather = S(color, 0.95);
  chest.add(m(sph(0.3), feather, 0, 0.42, 0, 0.95, 0.88, 1.15));
  chest.add(m(sph(0.2), S('#fbf8f0', 0.95), 0, 0.38, 0.18, 1, 1, 0.9));
  for (const side of [-1, 1]) {
    const w = m(sph(0.18), S('#e2ddd0', 0.95), side * 0.26, 0.45, -0.03, 0.35, 0.7, 1.1);
    w.rotation.x = -0.2;
    chest.add(w);
  }
  for (let i = -1; i <= 1; i++) {
    const t = m(sph(0.13), feather, i * 0.07, 0.62, -0.3, 0.28, 1, 0.5);
    t.rotation.x = -0.6;
    t.rotation.z = -i * 0.35;
    chest.add(t);
  }
  const head = new THREE.Group();
  head.position.set(0, 0.6, 0.2);
  head.userData.baseZ = 0.2;
  head.add(m(cap(0.07, 0.12), feather, 0, 0.06, 0.02));
  head.add(m(sph(0.12), feather, 0, 0.14, 0.04));
  const red = S('#d0302a', 0.6);
  for (let i = 0; i < 3; i++) head.add(m(sph(0.04 - i * 0.006), red, 0, 0.27 - i * 0.012, 0.07 - i * 0.05));
  head.add(m(sph(0.035), red, 0, 0.04, 0.13, 0.7, 1.3, 0.7));
  const beak = m(spike(0.04, 0.1), S('#e8a020', 0.5), 0, 0.12, 0.18);
  beak.rotation.x = Math.PI / 2;
  head.add(beak);
  for (const x of [-0.075, 0.075]) head.add(m(sph(0.02), S('#111', 0.3), x, 0.16, 0.12));
  body.add(head);
  const legMat = S('#e8a020', 0.6);
  const legs: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const l = new THREE.Group();
    l.position.set(side * 0.1, 0.24, 0.02);
    l.add(m(cap(0.02, 0.17), legMat, 0, -0.11, 0));
    for (const a of [-0.5, 0, 0.5]) {
      const toe = m(spike(0.014, 0.1), legMat, Math.sin(a) * 0.04, -0.22, Math.cos(a) * 0.04);
      toe.rotation.x = Math.PI / 2;
      toe.rotation.y = a;
      l.add(toe);
    }
    body.add(l);
    legs.push(l);
  }
  return finalize({ root, body, head, chest, height: 1.0, radius: 0.4, kind: 'quad', quadruped: true, bird: true, legs, legPhase: [0, Math.PI], hunch: 0 });
}

function buildRat(color: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const chest = new THREE.Group();
  body.add(chest);
  const fur = S(color, 0.95);
  const pink = S('#d89a9a', 0.6);
  chest.add(m(sph(0.3), fur, 0, 0.33, -0.02, 0.8, 0.72, 1.3));
  chest.add(m(sph(0.24), fur, 0, 0.32, -0.22, 0.95, 0.9, 1));
  chest.add(m(sph(0.22), S('#9a8470', 0.95), 0, 0.26, 0.05, 0.8, 0.6, 1.2));
  const head = new THREE.Group();
  head.position.set(0, 0.38, 0.38);
  head.add(m(sph(0.15), fur, 0, 0, 0, 0.9, 0.85, 1));
  const snout = m(spike(0.1, 0.26), fur, 0, -0.02, 0.17);
  snout.rotation.x = Math.PI / 2;
  head.add(snout, m(sph(0.03), pink, 0, -0.02, 0.3));
  for (const side of [-1, 1]) {
    head.add(m(sph(0.075), fur, side * 0.09, 0.12, -0.04, 1, 1, 0.32));
    head.add(m(sph(0.06), pink, side * 0.09, 0.12, -0.02, 1, 1, 0.25));
    head.add(m(sph(0.024), basic('#ff3030'), side * 0.07, 0.05, 0.11));
  }
  head.add(m(box(0.03, 0.04, 0.01), S('#f0ead0', 0.4), 0, -0.07, 0.24));
  body.add(head);
  const tail = new THREE.Group();
  tail.position.set(0, 0.3, -0.48);
  tail.add(m(taperTube('ratTail', [[0, 0, 0], [0, 0.04, -0.25], [0.1, 0.1, -0.5], [0.25, 0.08, -0.7], [0.3, 0.18, -0.86]], 0.04, 0.008, 14, 6), pink));
  body.add(tail);
  const legs = [
    quadLeg(-0.16, 0.2, 0.24, 0.045, 0.2, fur),
    quadLeg(0.16, 0.2, 0.24, 0.045, 0.2, fur),
    quadLeg(-0.17, 0.2, -0.24, 0.05, 0.2, fur),
    quadLeg(0.17, 0.2, -0.24, 0.05, 0.2, fur),
  ];
  legs.forEach((l) => body.add(l));
  return finalize({ root, body, head, chest, tail, height: 0.85, radius: 0.6, kind: 'quad', quadruped: true, legs, legPhase: FOUR_BEAT, hunch: 0 });
}

function buildCow(color: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const chest = new THREE.Group();
  body.add(chest);
  const hide = S(color, 0.9);
  const spot = S('#2a2420', 0.9);
  const pink = S('#e8a8a0', 0.7);
  const barrel = m(cap(0.36, 0.72), hide, 0, 0.95, 0, 1.02, 1, 1);
  barrel.rotation.x = Math.PI / 2;
  chest.add(barrel);
  // black-and-white patches (flattened spheres bulging from the barrel)
  const spots: [number, number, number, number, number, number][] = [
    [0.33, 1.0, 0.2, 0.32, 1, 1.1], [-0.33, 0.92, -0.25, 0.32, 0.9, 1.3], [0.05, 1.31, -0.35, 1.1, 0.3, 1],
    [-0.15, 1.3, 0.3, 0.9, 0.3, 0.8], [0.32, 0.88, -0.45, 0.3, 0.8, 0.8], [-0.3, 1.05, 0.45, 0.3, 0.8, 0.7],
  ];
  for (const [x, y, z, sx, sy, sz] of spots) chest.add(m(sph(0.2), spot, x, y, z, sx, sy, sz));
  chest.add(m(sph(0.12), pink, 0, 0.62, -0.28, 1, 0.8, 1));
  const neck = m(cap(0.2, 0.2), hide, 0, 1.12, 0.6);
  neck.rotation.x = 1.0;
  chest.add(neck);
  const head = new THREE.Group();
  head.position.set(0, 1.22, 0.85);
  head.add(m(sph(0.2), hide, 0, 0, 0.05, 0.9, 0.95, 1.25));
  head.add(m(sph(0.12), spot, 0.08, 0.1, 0.0, 0.8, 0.6, 1));
  head.add(m(sph(0.14), pink, 0, -0.1, 0.25, 1.15, 0.8, 0.9));
  for (const side of [-1, 1]) {
    head.add(m(sph(0.022), S(DARK), side * 0.05, -0.1, 0.37));
    head.add(m(sph(0.03), S('#111', 0.3), side * 0.13, 0.07, 0.13));
    head.add(m(sph(0.07), hide, side * 0.21, 0.06, -0.04, 1.4, 0.45, 0.8));
  }
  const horn: P3[] = [[0, 0, 0], [0.08, 0.04, 0], [0.16, 0.13, 0.03]];
  head.add(m(taperTube('cowHornR', horn, 0.034, 0.008, 8, 8), S('#e8dcc0', 0.5), 0.1, 0.15, -0.03));
  head.add(m(taperTube('cowHornL', mirror(horn), 0.034, 0.008, 8, 8), S('#e8dcc0', 0.5), -0.1, 0.15, -0.03));
  body.add(head);
  const tail = new THREE.Group();
  tail.position.set(0, 1.18, -0.72);
  tail.add(m(taperTube('cowTail', [[0, 0, 0], [0, -0.1, -0.08], [0, -0.4, -0.1], [0, -0.62, -0.08]], 0.025, 0.018, 8, 6), hide));
  tail.add(m(sph(0.05), spot, 0, -0.66, -0.08, 1, 1.5, 1));
  body.add(tail);
  const hoof = S('#2a201a', 0.6);
  const legs = [
    quadLeg(-0.24, 0.66, 0.42, 0.075, 0.66, hide, hoof),
    quadLeg(0.24, 0.66, 0.42, 0.075, 0.66, hide, hoof),
    quadLeg(-0.24, 0.66, -0.42, 0.08, 0.66, hide, hoof),
    quadLeg(0.24, 0.66, -0.42, 0.08, 0.66, hide, hoof),
  ];
  legs.forEach((l) => body.add(l));
  return finalize({ root, body, head, chest, tail, height: 1.6, radius: 0.85, kind: 'quad', quadruped: true, legs, legPhase: FOUR_BEAT, hunch: 0 });
}

// ------------------------------------------------------------------ Emberfang the Wyrm

function buildWyrm(color: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const chest = new THREE.Group();
  body.add(chest);
  const scale = smat(color, { rough: 0.55, metal: 0.15 });
  const belly = S('#e0a040', 0.7);
  const dark = S('#2a0a04', 0.5);
  chest.add(m(sph(0.55), scale, 0, 1.0, 0, 0.95, 0.8, 1.3));
  chest.add(m(sph(0.45), belly, 0, 0.86, 0.1, 0.85, 0.68, 1.2));
  for (let i = 0; i < 4; i++) chest.add(m(spike(0.07, 0.24), dark, 0, 1.42 - i * 0.03, 0.4 - i * 0.28));

  // tail (sinuous tapered tube) with spikes
  const tail = new THREE.Group();
  tail.position.set(0, 0.95, -0.6);
  const tailPts: P3[] = [[0, 0, 0], [0, -0.12, -0.6], [0.28, -0.3, -1.2], [-0.12, -0.45, -1.8], [0.02, -0.5, -2.3]];
  tail.add(m(taperTube('wyrmTail', tailPts, 0.38, 0.04, 18, 10), scale));
  const tc = new THREE.CatmullRomCurve3(tailPts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  for (let i = 1; i < 6; i++) {
    const u = i / 6.5;
    const p = tc.getPointAt(u);
    const r = 0.38 + (0.04 - 0.38) * u;
    tail.add(m(spike(0.06 * (1 - u * 0.6), 0.2 * (1 - u * 0.5)), dark, p.x, p.y + r * 0.9, p.z));
  }
  const tip = m(spike(0.1, 0.3), dark, 0.02, -0.5, -2.42);
  tip.rotation.x = -Math.PI / 2;
  tail.add(tip);
  body.add(tail);

  // curved neck + horned head
  const neck = new THREE.Group();
  neck.position.set(0, 1.2, 0.55);
  neck.add(m(taperTube('wyrmNeck', [[0, 0, 0], [0, 0.3, 0.18], [0, 0.62, 0.22], [0, 0.85, 0.42]], 0.3, 0.17, 12, 10), scale));
  for (let i = 0; i < 3; i++) neck.add(m(spike(0.05, 0.18), dark, 0, 0.3 + i * 0.22, 0.0 + i * 0.05 - 0.12));
  const head = new THREE.Group();
  head.position.set(0, 0.88, 0.5);
  head.add(m(sph(0.24), scale, 0, 0, 0, 0.9, 0.8, 1.15));
  const snout = m(cap(0.14, 0.26), scale, 0, -0.04, 0.3);
  snout.rotation.x = Math.PI / 2;
  head.add(snout);
  const jaw = new THREE.Group();
  jaw.position.set(0, -0.1, 0.08);
  const jm = m(cap(0.11, 0.26), belly, 0, -0.04, 0.22);
  jm.rotation.x = Math.PI / 2;
  jaw.add(jm);
  for (let i = 0; i < 4; i++) for (const x of [-0.07, 0.07]) jaw.add(m(spike(0.015, 0.06), S('#f4ecd8', 0.4), x, 0.04, 0.12 + i * 0.07));
  head.add(jaw);
  for (const side of [-1, 1]) {
    head.add(m(sph(0.05), basic('#ffb020'), side * 0.14, 0.07, 0.17, 1, 0.75, 0.8));
    head.add(m(sph(0.08), basic('#ffb020', 0.3), side * 0.14, 0.07, 0.17));
    head.add(m(cap(0.03, 0.12), dark, side * 0.13, 0.13, 0.14).rotateZ(Math.PI / 2 + side * 0.4));
    head.add(m(sph(0.02), basic('#ff6a10'), side * 0.05, 0.0, 0.43));
  }
  const horn: P3[] = [[0, 0, 0], [0.05, 0.15, -0.15], [0.08, 0.2, -0.4], [0.05, 0.3, -0.55]];
  head.add(m(taperTube('wyrmHornR', horn, 0.06, 0.008, 10, 8), dark, 0.12, 0.12, -0.05));
  head.add(m(taperTube('wyrmHornL', mirror(horn), 0.06, 0.008, 10, 8), dark, -0.12, 0.12, -0.05));
  neck.add(head);
  body.add(neck);

  // legs (upper + lower + clawed foot)
  const legs: THREE.Group[] = [];
  for (const [x, z] of [[-1, 1], [1, 1], [-1, -1], [1, -1]] as const) {
    const l = new THREE.Group();
    l.position.set(x * 0.4, 0.66, z * 0.42);
    l.add(m(sph(0.16), scale, 0, 0, 0));
    l.add(m(cap(0.12, 0.22), scale, 0, -0.2, 0));
    l.add(m(cap(0.09, 0.18), scale, 0, -0.44, 0.04));
    l.add(m(sph(0.13), scale, 0, -0.6, 0.08, 1, 0.45, 1.3));
    for (const cx of [-0.06, 0, 0.06]) {
      const c = m(spike(0.025, 0.1), dark, cx, -0.62, 0.24);
      c.rotation.x = Math.PI / 2;
      l.add(c);
    }
    body.add(l);
    legs.push(l);
  }

  // spread wings
  const wl = batWing('#7a1a0a', '#3a0a04', 1.8, -1);
  const wr = batWing('#7a1a0a', '#3a0a04', 1.8, 1);
  wl.position.set(-0.3, 1.35, 0.1);
  wr.position.set(0.3, 1.35, 0.1);
  body.add(wl, wr);
  return finalize({
    root, body, head, chest, neck, jaw, tail, height: 2.3, radius: 1.0, kind: 'wyrm', quadruped: true, wings: [wl, wr], legs, legPhase: FOUR_BEAT, hunch: 0,
  });
}

// ------------------------------------------------------------------ monsters

export function buildMonster(shape: MonsterShape, color: string, id: string): Rig {
  switch (shape) {
    case 'chicken':
      return buildChicken(color);
    case 'rat':
      return buildRat(color);
    case 'cow':
      return buildCow(color);
    case 'goblin':
      if (id === 'goblin_raider') {
        return buildHumanoid({
          skin: color, tunic: '#6a3a2a', pants: '#3a2a1a', armor: '#8e8a86', helm: { color: '#7a7672', kind: 'iron' }, loincloth: '#5a3a22',
          weapon: { kind: 'scimitar', color: '#c8ccd0' }, ears: true, hunch: 0.3, eyeGlow: '#f0d040', rootScale: 0.8,
        });
      }
      return buildHumanoid({
        skin: color, tunic: color, pants: '#3a2a1a', loincloth: '#6a4a2a', weapon: { kind: 'club' }, ears: true, hunch: 0.38, eyeGlow: '#f0d040', boots: '#4a3a22', rootScale: 0.8,
      });
    case 'skeleton':
      return buildHumanoid({ skin: color, tunic: color, pants: color, bony: true, weapon: { kind: 'sword', color: '#9a9a9a' }, eyeGlow: '#60ff90', shield: '#5a5048' });
    case 'wizard':
      return buildHumanoid({
        skin: '#c8b8a8', tunic: color, pants: color, robe: color, hat: color, beard: '#cfc8c0', weapon: { kind: 'staff', glow: '#b060ff' }, eyeGlow: '#c080ff', hunch: 0.08,
      });
    case 'demon':
      return buildHumanoid({
        skin: color, tunic: color, pants: '#5a1a12', loincloth: '#2a0a08', horns: true, wings: '#4a120e', tail: color, eyeGlow: '#ffd040', bulk: 1.32, hunch: 0.12, boots: '#2a0a08',
      });
    case 'gatekeeper':
      return buildHumanoid({
        skin: color, tunic: '#5a5a5a', pants: '#3a3a3a', armor: '#6a6a6a', armorLegs: '#5a5a5a', helm: { color: '#7a7a7a', kind: 'spiked' }, shield: '#7a5a30',
        weapon: { kind: 'sword', color: '#8e8a86' }, ears: true, hunch: 0.2, bulk: 1.15, eyeGlow: '#f0d040',
      });
    case 'shaman':
      return buildHumanoid({ skin: color, tunic: '#6a2a2a', pants: '#3a2a1a', robe: '#6a2a2a', ears: true, mask: true, weapon: { kind: 'staff', glow: '#50ff80' }, eyeGlow: '#50ff80', hunch: 0.3 });
    case 'king':
      return buildHumanoid({
        skin: color, tunic: '#8a2a3a', pants: '#3a2a1a', crown: true, cape: '#5a1a6a', belly: true, ears: true, weapon: { kind: 'hammer', color: '#9a9aa0' }, bulk: 1.25, hunch: 0.15, eyeGlow: '#f0d040',
      });
    case 'wyrm':
      return buildWyrm(color);
  }
}

// ------------------------------------------------------------------ animation

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const easeIn = (x: number) => Math.pow(clamp01(x), 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Pose all limbs for this frame. */
export function animateRig(rig: Rig, pose: RigPose): void {
  const breath = Math.sin(pose.idlePhase * 2.1 + pose.t * 2.1);
  if (rig.kind === 'humanoid') animateHumanoid(rig, pose, breath);
  else if (rig.kind === 'quad') animateQuad(rig, pose, breath);
  else animateWyrm(rig, pose, breath);

  if (rig.wings) {
    const big = rig.kind === 'wyrm';
    const strike = pose.attack >= 0 ? Math.sin(pose.attack * Math.PI) * 0.5 : 0;
    for (const w of rig.wings) {
      const side = (w.userData.side as number) ?? 1;
      const flap = Math.sin(pose.t * (big ? 2.2 : 3.2) + pose.idlePhase) * (big ? 0.42 : 0.3);
      w.rotation.y = side * (big ? 0.25 : 0.45);
      w.rotation.z = side * (0.15 + flap + strike);
    }
  }
  if (rig.tail) {
    const sp = rig.kind === 'wyrm' ? 1.2 : 2.2;
    rig.tail.rotation.y = Math.sin(pose.t * sp + pose.idlePhase) * (pose.moving ? 0.4 : 0.25);
  }
}

function animateHumanoid(r: Rig, p: RigPose, breath: number) {
  const amp = r.robed ? 0.28 : 0.62;
  const ws = p.moving ? Math.sin(p.walkPhase) : 0;
  const lift = p.moving ? Math.abs(Math.sin(p.walkPhase)) : 0;

  let armRx = p.moving ? -ws * 0.55 : -0.1 + breath * 0.03;
  let armLx = p.moving ? ws * 0.55 : -0.1 - breath * 0.03;
  let armRz = 0.12;
  let armLz = -0.12;
  let elbowR = p.moving ? -0.3 - Math.max(0, -ws) * 0.45 : -0.2;
  let elbowL = p.moving ? -0.3 - Math.max(0, ws) * 0.45 : -0.2;
  let spineX = r.hunch + (p.moving ? 0.06 : 0);
  let spineY = p.moving ? ws * 0.08 : 0;
  let kneeBias = 0;
  let headY = p.moving ? 0 : Math.sin(p.idlePhase * 0.4 + p.t * 0.4) * 0.15;

  if (r.twoHanded && !p.moving && p.attack < 0) {
    // hold staff / warhammer ready
    armRx = -0.45 + breath * 0.02;
    elbowR = -0.7;
  }

  const cast = p.cast ?? -1;
  const bow = r.activeTool === 'bow' && r.bowRig ? r.bowRig : null;
  let bowRaise = 0;
  let bowDraw = 0;
  if (bow && p.attack >= 0 && cast < 0) {
    // Bow shot: raise the bow upright (0–0.18), draw the string back (→0.56), crisp release, settle.
    const k = clamp01(p.attack);
    const raise = k < 0.18 ? smooth(k / 0.18) : k < 0.66 ? 1 : 1 - smooth((k - 0.66) / 0.34);
    bowRaise = raise;
    bowDraw = k < 0.18 ? 0 : k < 0.56 ? easeOut((k - 0.18) / 0.38) : k < 0.6 ? 1 - (k - 0.56) / 0.04 : 0;
    armRx = lerp(armRx, -1.5, raise);
    elbowR = lerp(elbowR, -0.04, raise);
    armRz = lerp(armRz, 0.02, raise);
    // the draw hand pulls back to the cheek, then springs forward a touch on release
    const recoil = k >= 0.56 && k < 0.7 ? Math.sin(((k - 0.56) / 0.14) * Math.PI) * 0.25 : 0;
    armLx = lerp(armLx, -1.45 + recoil, raise);
    elbowL = lerp(elbowL, -0.6 - 1.15 * bowDraw, raise);
    armLz = lerp(armLz, -0.35, raise);
    spineY = 0.32 * raise;
    headY = -0.25 * raise;
    kneeBias = 0.06 * raise;
  }
  if (cast >= 0) {
    // Staff raise: lift the staff high overhead (wind-up), thrust it towards the target, settle.
    const k = clamp01(cast);
    let ax: number;
    let ex: number;
    if (k < 0.35) {
      const u = smooth(k / 0.35);
      ax = lerp(armRx, -2.9, u);
      ex = lerp(elbowR, -0.15, u);
    } else if (k < 0.6) {
      const u = easeOut((k - 0.35) / 0.25);
      ax = lerp(-2.9, -1.55, u);
      ex = lerp(-0.15, -0.05, u);
    } else {
      const u = smooth((k - 0.6) / 0.4);
      ax = lerp(-1.55, armRx, u);
      ex = lerp(-0.05, elbowR, u);
    }
    armRx = ax;
    elbowR = ex;
    armRz = 0.05;
    armLx = -0.5 - 0.4 * Math.sin(k * Math.PI);
    elbowL = -0.9;
    spineX -= 0.12 * Math.sin(k * Math.PI);
    headY = 0;
    if (r.orb) r.orb.scale.setScalar(1 + 0.9 * Math.sin(k * Math.PI));
  } else if (p.attack >= 0 && !bow) {
    const k = clamp01(p.attack);
    const restX = armRx;
    const restE = elbowR;
    let ax: number;
    let ex: number;
    let sy: number;
    if (k < 0.38) {
      const u = smooth(k / 0.38);
      ax = lerp(restX, -2.7, u);
      ex = lerp(restE, -1.1, u);
      sy = 0.4 * u;
      armRz = lerp(0.12, 0.35, u);
    } else if (k < 0.7) {
      const u = easeOut((k - 0.38) / 0.32);
      ax = lerp(-2.7, 0.35, u);
      ex = lerp(-1.1, -0.1, u);
      sy = lerp(0.4, -0.35, u);
      armRz = lerp(0.35, 0.05, u);
    } else {
      const u = smooth((k - 0.7) / 0.3);
      ax = lerp(0.35, restX, u);
      ex = lerp(-0.1, restE, u);
      sy = lerp(-0.35, 0, u);
    }
    armRx = ax;
    elbowR = ex;
    spineY = sy;
    spineX += 0.14 * Math.sin(k * Math.PI);
    if (r.twoHanded) {
      armLx = armRx * 0.9;
      elbowL = elbowR;
      armLz = -0.02;
    } else {
      armLx = -0.55; // guard (shield up)
      elbowL = -0.7;
    }
    kneeBias = 0.1 * Math.sin(k * Math.PI);
  } else if (p.action === 'chop') {
    const u = (p.actionPhase % 0.9) / 0.9;
    let ax: number;
    let az: number;
    let sy: number;
    if (u < 0.55) {
      const v = smooth(u / 0.55);
      ax = -0.7 - 1.3 * v;
      az = 0.15 + 0.6 * v;
      sy = 0.55 * v;
    } else if (u < 0.72) {
      const v = easeOut((u - 0.55) / 0.17);
      ax = -2.0 + 1.2 * v;
      az = 0.75 - 1.05 * v;
      sy = 0.55 - 0.85 * v;
    } else {
      const v = smooth((u - 0.72) / 0.28);
      ax = -0.8 + 0.1 * v;
      az = -0.3 + 0.45 * v;
      sy = -0.3 + 0.3 * v;
    }
    armRx = ax;
    armRz = az;
    elbowR = -0.35;
    armLx = ax * 0.85;
    armLz = -0.1 + az * 0.5;
    elbowL = -0.6;
    spineY = sy;
    kneeBias = 0.12;
    headY = 0;
  } else if (p.action === 'mine') {
    const u = (p.actionPhase % 0.9) / 0.9;
    let ax: number;
    let ex: number;
    let sx: number;
    if (u < 0.5) {
      const v = smooth(u / 0.5);
      ax = -0.5 - 2.5 * v;
      ex = -0.3 - 0.9 * v;
      sx = -0.12 * v;
    } else if (u < 0.66) {
      const v = easeIn((u - 0.5) / 0.16);
      ax = -3.0 + 2.5 * v;
      ex = -1.2 + 1.05 * v;
      sx = -0.12 + 0.45 * v;
    } else {
      const v = smooth((u - 0.66) / 0.34);
      ax = -0.5;
      ex = -0.15 - 0.15 * v;
      sx = 0.33 - 0.33 * v;
    }
    armRx = ax;
    elbowR = ex;
    armLx = ax * 0.95;
    elbowL = ex;
    armRz = -0.05;
    armLz = 0.05;
    spineX += sx;
    kneeBias = u >= 0.5 && u < 0.9 ? 0.25 : 0.1;
    headY = 0;
  } else if (p.action === 'fish') {
    const a = p.actionPhase;
    let ax: number;
    if (a < 0.4) ax = -0.5 - 1.8 * smooth(a / 0.4);
    else if (a < 0.9) ax = -2.3 + 1.4 * easeOut((a - 0.4) / 0.5);
    else ax = -0.9 + Math.sin(p.t * 2.2) * 0.06;
    armRx = ax;
    elbowR = -0.45;
    armLx = -0.35;
    elbowL = -0.5;
    headY = 0;
  }

  r.armR!.rotation.set(armRx, 0, armRz);
  r.armL!.rotation.set(armLx, 0, armLz);
  r.elbowR!.rotation.x = elbowR;
  r.elbowL!.rotation.x = elbowL;
  r.legL!.rotation.x = -ws * amp - kneeBias * 0.6;
  r.legR!.rotation.x = ws * amp - kneeBias * 0.6;
  r.kneeL!.rotation.x = (p.moving ? 0.1 + Math.max(0, Math.sin(p.walkPhase - 1.3)) * 0.85 : 0.04) + kneeBias * 1.2;
  r.kneeR!.rotation.x = (p.moving ? 0.1 + Math.max(0, Math.sin(p.walkPhase + Math.PI - 1.3)) * 0.85 : 0.04) + kneeBias * 1.2;
  r.spine!.rotation.x = spineX;
  r.spine!.rotation.y = spineY;
  if (r.head) {
    r.head.rotation.x = -spineX * 0.7 + breath * 0.02;
    r.head.rotation.y = headY - spineY * 0.5;
  }
  r.chest?.scale.set(1 + breath * 0.012, 1 + breath * 0.018, 1 + breath * 0.02);
  if (r.orb && cast < 0) r.orb.scale.setScalar(1 + 0.08 * Math.sin(p.t * 3 + p.idlePhase));
  if (r.bowRig && r.tools?.bow) {
    poseBow(r.tools.bow, r.bowRig, bowRaise, bowDraw);
    r.bowDraw = bowDraw;
  }
  r.body.position.y = p.moving ? lift * 0.045 : breath * 0.008 - kneeBias * 0.12;
  if (r.cape) {
    r.cape.rotation.x = 0.08 - spineX * 0.6 + (p.moving ? 0.38 + lift * 0.1 : 0.04 * Math.sin(p.t * 1.3 + p.idlePhase));
    r.cape.rotation.z = Math.sin(p.t * 1.7 + p.idlePhase) * 0.03;
  }
}

function animateLegs(r: Rig, p: RigPose, amp: number) {
  const legs = r.legs ?? [];
  const ph = r.legPhase ?? [];
  legs.forEach((l, i) => (l.rotation.x = p.moving ? Math.sin(p.walkPhase + (ph[i] ?? 0)) * amp : 0));
}

function animateQuad(r: Rig, p: RigPose, breath: number) {
  animateLegs(r, p, r.bird ? 0.75 : 0.5);
  r.body.position.y = p.moving ? Math.abs(Math.sin(p.walkPhase * (r.bird ? 1 : 2))) * 0.03 : breath * 0.006;
  r.chest?.scale.set(1 + breath * 0.015, 1 + breath * 0.02, 1 + breath * 0.01);
  if (!r.head) return;
  let hx = Math.sin(p.idlePhase * 1.4 + p.t * 1.4) * 0.06;
  if (!p.moving && !r.bird) hx += Math.pow(Math.max(0, Math.sin(p.idlePhase + p.t * 0.35)), 4) * 0.45; // graze / sniff
  if (r.bird) {
    const baseZ = (r.head.userData.baseZ as number) ?? 0;
    r.head.position.z = baseZ + (p.moving ? Math.sin(p.walkPhase * 2) * 0.04 : 0);
    if (!p.moving) hx += Math.pow(Math.max(0, Math.sin(p.idlePhase + p.t * 0.9)), 8) * 0.8; // ground pecks
  }
  if (p.attack >= 0) hx += Math.sin(clamp01(p.attack) * Math.PI) * (r.bird ? 0.9 : 0.5);
  r.head.rotation.x = hx;
  r.head.rotation.y = p.moving ? 0 : Math.sin(p.idlePhase * 0.5 + p.t * 0.5) * 0.2;
}

function animateWyrm(r: Rig, p: RigPose, breath: number) {
  animateLegs(r, p, 0.35);
  r.body.position.y = p.moving ? Math.abs(Math.sin(p.walkPhase * 2)) * 0.03 : breath * 0.02;
  r.chest?.scale.set(1 + breath * 0.02, 1 + breath * 0.03, 1 + breath * 0.015);
  const strike = p.attack >= 0 ? Math.sin(clamp01(p.attack) * Math.PI) : 0;
  if (r.neck) {
    r.neck.rotation.x = -0.05 + Math.sin(p.t * 0.8 + p.idlePhase) * 0.05 + strike * 0.55;
    r.neck.rotation.y = Math.sin(p.t * 0.6) * 0.12;
  }
  if (r.head) r.head.rotation.x = -(r.neck?.rotation.x ?? 0) * 0.5;
  if (r.jaw) r.jaw.rotation.x = strike > 0 ? strike * 0.6 : 0.05 + Math.max(0, Math.sin(p.t * 0.9)) * 0.08;
}
