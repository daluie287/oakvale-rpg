/**
 * Procedural, tileable <canvas> textures (CanvasTexture) — zero external images.
 * Each texture is generated once per key, cached, and released by disposeTextures().
 * Neutral "detail" textures (bark, foliage, stone) are near-white so material colours tint them.
 */
import * as THREE from 'three';

const cache = new Map<string, THREE.CanvasTexture>();

/** Deterministic PRNG so every generated texture looks the same each session. */
function prng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

/** Draw `fn` at (x, y) plus wrapped copies so shapes crossing an edge tile seamlessly. */
function wrapped(size: number, x: number, y: number, r: number, fn: (x: number, y: number) => void) {
  for (const ox of [-size, 0, size]) {
    for (const oy of [-size, 0, size]) {
      const px = x + ox;
      const py = y + oy;
      if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
      fn(px, py);
    }
  }
}

function blob(ctx: CanvasRenderingContext2D, size: number, x: number, y: number, r: number, color: string, alpha: number) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  wrapped(size, x, y, r, (px, py) => {
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}

function finish(key: string, canvas: HTMLCanvasElement, repeat: [number, number] = [1, 1], color = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = 4;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  cache.set(key, t);
  return t;
}

function cached(key: string, make: () => THREE.CanvasTexture): THREE.CanvasTexture {
  return cache.get(key) ?? make();
}

export interface GroundPalette {
  base: string;
  dark: string;
  light: string;
  patch: string;
  /** Grass blades (false for stone / ash floors). */
  blades: boolean;
}

/** Grass with subtle blades & mottled earth patches (or a speckled stone/ash floor). */
export function groundTexture(key: string, pal: GroundPalette, seed = 1): THREE.CanvasTexture {
  return cached(`ground:${key}`, () => {
    const S = 256;
    const [c, ctx] = makeCanvas(S);
    const r = prng(seed * 97 + 13);
    ctx.fillStyle = pal.base;
    ctx.fillRect(0, 0, S, S);
    // mottling
    for (let i = 0; i < 70; i++) blob(ctx, S, r() * S, r() * S, 10 + r() * 30, r() > 0.5 ? pal.dark : pal.light, 0.12 + r() * 0.12);
    // earth patches
    for (let i = 0; i < 6; i++) {
      const x = r() * S;
      const y = r() * S;
      for (let k = 0; k < 6; k++) blob(ctx, S, x + (r() - 0.5) * 26, y + (r() - 0.5) * 26, 5 + r() * 9, pal.patch, 0.35);
    }
    // fine speckle
    for (let i = 0; i < 900; i++) blob(ctx, S, r() * S, r() * S, 0.6 + r() * 1.2, r() > 0.5 ? pal.dark : pal.light, 0.35);
    if (pal.blades) {
      ctx.lineCap = 'round';
      for (let i = 0; i < 1400; i++) {
        const x = r() * S;
        const y = r() * S;
        const h = 3 + r() * 6;
        const lean = (r() - 0.5) * 4;
        ctx.strokeStyle = r() > 0.45 ? pal.light : pal.dark;
        ctx.globalAlpha = 0.45 + r() * 0.4;
        ctx.lineWidth = 0.8 + r() * 0.8;
        wrapped(S, x, y, h + 4, (px, py) => {
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.quadraticCurveTo(px + lean * 0.3, py - h * 0.6, px + lean, py - h);
          ctx.stroke();
        });
      }
      ctx.globalAlpha = 1;
    }
    return finish(`ground:${key}`, c, [7, 7]);
  });
}

/** Packed dirt path with pebbles, or rounded cobblestones with mortar gaps. */
export function pathTexture(kind: 'dirt' | 'cobble', tint = '#9a7a4a'): THREE.CanvasTexture {
  return cached(`path:${kind}:${tint}`, () => {
    const S = 256;
    const [c, ctx] = makeCanvas(S);
    const r = prng(kind === 'dirt' ? 71 : 73);
    const base = new THREE.Color(tint);
    const hex = (k: number) => `#${base.clone().multiplyScalar(k).getHexString()}`;
    if (kind === 'dirt') {
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, S, S);
      for (let i = 0; i < 90; i++) blob(ctx, S, r() * S, r() * S, 8 + r() * 22, r() > 0.5 ? hex(0.8) : hex(1.15), 0.18);
      for (let i = 0; i < 160; i++) {
        const x = r() * S;
        const y = r() * S;
        const rr = 1.5 + r() * 3.5;
        blob(ctx, S, x + 0.8, y + 0.8, rr, hex(0.55), 0.5);
        blob(ctx, S, x, y, rr, r() > 0.5 ? '#b8ad9c' : '#8a8274', 0.9);
      }
      for (let i = 0; i < 1500; i++) blob(ctx, S, r() * S, r() * S, 0.5 + r(), r() > 0.5 ? hex(0.7) : hex(1.25), 0.4);
    } else {
      ctx.fillStyle = hex(0.45);
      ctx.fillRect(0, 0, S, S);
      const rows = 6;
      const h = S / rows;
      for (let row = 0; row < rows; row++) {
        const off = (row % 2) * (h / 2);
        for (let col = 0; col < rows + 1; col++) {
          const x = col * h + off + (r() - 0.5) * 6;
          const y = row * h + h / 2 + (r() - 0.5) * 6;
          const w = h * (0.42 + r() * 0.06);
          const k = 0.85 + r() * 0.35;
          ctx.fillStyle = hex(k);
          wrapped(S, x, y, w + 2, (px, py) => {
            ctx.beginPath();
            ctx.ellipse(px, py, w, w * 0.86, r() * 0.4, 0, Math.PI * 2);
            ctx.fill();
          });
          blob(ctx, S, x - w * 0.3, y - w * 0.3, w * 0.35, '#ffffff', 0.08);
        }
      }
      for (let i = 0; i < 1200; i++) blob(ctx, S, r() * S, r() * S, 0.5 + r(), r() > 0.5 ? hex(0.6) : hex(1.2), 0.35);
    }
    return finish(`path:${kind}:${tint}`, c, [1, 1]);
  });
}

/** Neutral bark: vertical fibrous streaks and knots (tint with the material colour). */
export function barkTexture(): THREE.CanvasTexture {
  return cached('bark', () => {
    const S = 128;
    const [c, ctx] = makeCanvas(S);
    const r = prng(5);
    ctx.fillStyle = '#d8d0c4';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 70; i++) {
      const x = r() * S;
      const w = 1 + r() * 3;
      ctx.fillStyle = r() > 0.4 ? '#8a8076' : '#f0ebe2';
      ctx.globalAlpha = 0.35 + r() * 0.4;
      for (const ox of [-S, 0, S]) {
        ctx.beginPath();
        ctx.moveTo(x + ox, 0);
        for (let y = 0; y <= S; y += 16) ctx.lineTo(x + ox + Math.sin(y * 0.09 + i) * 2.5, y);
        ctx.lineTo(x + ox + w, S);
        ctx.lineTo(x + ox + w, 0);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 5; i++) {
      const x = r() * S;
      const y = r() * S;
      blob(ctx, S, x, y, 4 + r() * 3, '#6a6058', 0.7);
      blob(ctx, S, x, y, 2, '#4a4038', 0.8);
    }
    return finish('bark', c, [2, 1]);
  });
}

/** Neutral speckled foliage: clustered leaf dabs with highlights and shade. */
export function foliageTexture(): THREE.CanvasTexture {
  return cached('foliage', () => {
    const S = 128;
    const [c, ctx] = makeCanvas(S);
    const r = prng(9);
    ctx.fillStyle = '#c8c8c0';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 520; i++) {
      const x = r() * S;
      const y = r() * S;
      const k = r();
      ctx.fillStyle = k > 0.66 ? '#ffffff' : k > 0.33 ? '#a8a8a0' : '#7e7e76';
      ctx.globalAlpha = 0.55;
      const a = r() * Math.PI;
      wrapped(S, x, y, 6, (px, py) => {
        ctx.beginPath();
        ctx.ellipse(px, py, 3.5 + r() * 2, 1.6 + r(), a, 0, Math.PI * 2);
        ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
    return finish('foliage', c, [2, 2]);
  });
}

/** Stone blocks / boulders; `mossy` adds green moss patches in the cracks. */
export function stoneTexture(mossy = false): THREE.CanvasTexture {
  const key = mossy ? 'stone:moss' : 'stone';
  return cached(key, () => {
    const S = 128;
    const [c, ctx] = makeCanvas(S);
    const r = prng(mossy ? 31 : 29);
    ctx.fillStyle = '#d6d4d0';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 50; i++) blob(ctx, S, r() * S, r() * S, 5 + r() * 16, r() > 0.5 ? '#a8a6a2' : '#f2f0ec', 0.25);
    ctx.strokeStyle = '#6a6864';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 9; i++) {
      let x = r() * S;
      let y = r() * S;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (r() - 0.5) * 22;
        y += (r() - 0.5) * 22;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 700; i++) blob(ctx, S, r() * S, r() * S, 0.5 + r(), r() > 0.5 ? '#8a8884' : '#ffffff', 0.35);
    if (mossy) {
      for (let i = 0; i < 14; i++) {
        const x = r() * S;
        const y = r() * S;
        for (let k = 0; k < 8; k++) blob(ctx, S, x + (r() - 0.5) * 20, y + (r() - 0.5) * 12, 2 + r() * 5, r() > 0.5 ? '#5a8a3a' : '#7aa84a', 0.55);
      }
    }
    return finish(key, c, [1, 1]);
  });
}

/** Animated water ripples (scroll `offset` every frame). */
export function waterTexture(deep: string, light: string, key = 'water'): THREE.CanvasTexture {
  return cached(`water:${key}`, () => {
    const S = 256;
    const [c, ctx] = makeCanvas(S);
    const r = prng(17);
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, deep);
    g.addColorStop(0.5, light);
    g.addColorStop(1, deep);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 40; i++) blob(ctx, S, r() * S, r() * S, 12 + r() * 24, r() > 0.5 ? deep : light, 0.18);
    // ripple highlights: short curved arcs, tile-safe
    ctx.lineCap = 'round';
    for (let i = 0; i < 140; i++) {
      const x = r() * S;
      const y = r() * S;
      const w = 6 + r() * 16;
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.18 + r() * 0.35;
      ctx.lineWidth = 0.8 + r() * 1.4;
      wrapped(S, x, y, w + 2, (px, py) => {
        ctx.beginPath();
        ctx.moveTo(px - w, py);
        ctx.quadraticCurveTo(px, py - 3 - r() * 2, px + w, py);
        ctx.stroke();
      });
    }
    ctx.globalAlpha = 1;
    return finish(`water:${key}`, c, [6, 1]);
  });
}

/** Glowing lava: cooled dark crust floating on bright molten cracks (use as map + emissiveMap). */
export function lavaTexture(): THREE.CanvasTexture {
  return cached('lava', () => {
    const S = 256;
    const [c, ctx] = makeCanvas(S);
    const r = prng(23);
    ctx.fillStyle = '#ff7a12';
    ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 40; i++) blob(ctx, S, r() * S, r() * S, 10 + r() * 30, r() > 0.5 ? '#ffd040' : '#ff4a00', 0.4);
    // crust plates
    for (let i = 0; i < 46; i++) {
      const x = r() * S;
      const y = r() * S;
      const w = 10 + r() * 22;
      ctx.fillStyle = r() > 0.5 ? '#2a1410' : '#3a1a12';
      ctx.globalAlpha = 0.92;
      wrapped(S, x, y, w + 2, (px, py) => {
        ctx.beginPath();
        const n = 6;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const rr = w * (0.6 + r() * 0.4);
          ctx.lineTo(px + Math.cos(a) * rr, py + Math.sin(a) * rr * 0.7);
        }
        ctx.closePath();
        ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
    return finish('lava', c, [5, 1]);
  });
}

/** Soft radial glow sprite (sparkles, fishing-spot shimmer, click ring). */
export function glowTexture(): THREE.CanvasTexture {
  return cached('glow', () => {
    const S = 64;
    const [c, ctx] = makeCanvas(S);
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    const t = finish('glow', c);
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  });
}

export function disposeTextures() {
  cache.forEach((t) => t.dispose());
  cache.clear();
}
