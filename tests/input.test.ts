import { describe, expect, it } from 'vitest';
import { DRAG_THRESHOLD_PX, isDrag } from '../src/world/constants.ts';

describe('3D tap vs drag (regression: vertical scroll targeting monsters)', () => {
  it('vertical swipes count as drags, not taps', () => {
    expect(isDrag(100, 100, 100, 160)).toBe(true);
    expect(isDrag(100, 100, 102, 100 - (DRAG_THRESHOLD_PX + 1))).toBe(true);
  });
  it('diagonal movement uses 2D distance', () => {
    expect(isDrag(0, 0, 6, 6)).toBe(true); // ~8.49px
    expect(isDrag(0, 0, 5, 5)).toBe(false); // ~7.07px
  });
  it('small jitter is still a tap', () => {
    expect(isDrag(50, 50, 53, 54)).toBe(false);
    expect(isDrag(50, 50, 50, 50)).toBe(false);
  });
});
