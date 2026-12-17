/** Kept free of three.js imports so the 3D bundle can be lazy-loaded. */
export const PLAYER_KEY = 'player';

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
