/**
 * Procedural low-poly builders: characters, monsters and props.
 * Everything is made from primitive geometry — zero external assets.
 * Geometries & materials are cached and shared; call disposeCaches() on teardown.
 */
import * as THREE from 'three';

// ------------------------------------------------------------------ caches

const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.Material>();

export function cachedGeo<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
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

export const sphere = (r: number, w = 16, h = 12) => cachedGeo(`s${r},${w},${h}`, () => new THREE.SphereGeometry(r, w, h));
export const capsule = (r: number, len: number, cap = 6, radial = 10) =>
  cachedGeo(`p${r},${len},${cap},${radial}`, () => new THREE.CapsuleGeometry(r, len, cap, radial));

/** Smooth-shaded PBR material for sculpted characters & hero props (cached). */
export function smat(
  color: string | number,
  opts: { rough?: number; metal?: number; emissive?: string | number; emissiveIntensity?: number; map?: THREE.Texture; side?: THREE.Side } = {},
): THREE.MeshStandardMaterial {
  const key = `s${color}|${opts.rough ?? 0.75}|${opts.metal ?? 0}|${opts.emissive ?? ''}|${opts.emissiveIntensity ?? 1}|${opts.map?.uuid ?? ''}|${opts.side ?? 0}`;
  let m = matCache.get(key) as THREE.MeshStandardMaterial | undefined;
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.rough ?? 0.75,
      metalness: opts.metal ?? 0,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissive ? (opts.emissiveIntensity ?? 1) : 0,
      map: opts.map ?? null,
      side: opts.side ?? THREE.FrontSide,
    });
    matCache.set(key, m);
  }
  return m;
}

/** Smooth lambert, optionally textured (cheap; used for textured props like trees, rocks, bridges). */
export function lmat(
  color: string | number,
  map?: THREE.Texture,
  opts: { emissive?: string | number; emissiveIntensity?: number; emissiveMap?: THREE.Texture; transparent?: boolean; opacity?: number } = {},
): THREE.MeshLambertMaterial {
  const key = `L${color}|${map?.uuid ?? ''}|${opts.emissive ?? ''}|${opts.emissiveIntensity ?? 1}|${opts.emissiveMap?.uuid ?? ''}|${opts.opacity ?? 1}`;
  let m = matCache.get(key) as THREE.MeshLambertMaterial | undefined;
  if (!m) {
    const opacity = opts.opacity ?? 1;
    m = new THREE.MeshLambertMaterial({
      color,
      map: map ?? null,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissive ? (opts.emissiveIntensity ?? 1) : 0,
      emissiveMap: opts.emissiveMap ?? null,
      transparent: opts.transparent ?? opacity < 1,
      opacity,
      depthWrite: opacity >= 1,
    });
    matCache.set(key, m);
  }
  return m;
}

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
