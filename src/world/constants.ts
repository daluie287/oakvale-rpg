/** Kept free of three.js imports so the 3D bundle can be lazy-loaded. */
export const PLAYER_KEY = 'player';

/** Player walk speed in the 3D world (units / s). A full cross-river walk takes well under 8 s. */
export const PLAYER_WALK_SPEED = 5.2;

export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

/** Tap-vs-drag threshold in CSS px (2D distance from the press point). */
export const DRAG_THRESHOLD_PX = 8;
export function isDrag(startX: number, startY: number, x: number, y: number): boolean {
  return Math.hypot(x - startX, y - startY) > DRAG_THRESHOLD_PX;
}

/** Renderer quality preset: phones / tablets get a lighter pixel ratio and shadow map. */
export interface RenderPreset {
  mobile: boolean;
  pixelRatio: number;
  shadowMapSize: number;
}

/** Narrow viewports are treated as mobile even with a fine pointer. */
export const MOBILE_MAX_WIDTH = 768;

export function renderPreset(env: { coarsePointer: boolean; width: number; devicePixelRatio: number }): RenderPreset {
  const dpr = Number.isFinite(env.devicePixelRatio) && env.devicePixelRatio > 0 ? env.devicePixelRatio : 1;
  const mobile = env.coarsePointer || env.width < MOBILE_MAX_WIDTH;
  return mobile ? { mobile, pixelRatio: Math.min(dpr, 1.5), shadowMapSize: 512 } : { mobile, pixelRatio: Math.min(dpr, 2), shadowMapSize: 1024 };
}

/** Reads the current window (safe outside browsers: falls back to the desktop preset). */
export function currentRenderPreset(): RenderPreset {
  if (typeof window === 'undefined') return renderPreset({ coarsePointer: false, width: 1280, devicePixelRatio: 1 });
  let coarse = false;
  try {
    coarse = !!window.matchMedia?.('(pointer: coarse)').matches;
  } catch {
    coarse = false;
  }
  return renderPreset({ coarsePointer: coarse, width: window.innerWidth, devicePixelRatio: window.devicePixelRatio || 1 });
}
