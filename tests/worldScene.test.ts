// @vitest-environment jsdom
/**
 * 3D scene regressions without a GPU: three's WebGLRenderer is replaced by a fake and the 2D canvas
 * context used for procedural textures is stubbed, so zone building and SceneManager logic run in jsdom.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { renderers, FakeRenderer } = vi.hoisted(() => {
  const renderers: InstanceType<typeof FakeRenderer>[] = [];
  class FakeRenderer {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    toneMapping = 0;
    toneMappingExposure = 1;
    outputColorSpace = '';
    pixelRatio = 1;
    setPixelRatio = vi.fn((r: number) => {
      this.pixelRatio = r;
    });
    setSize = vi.fn();
    render = vi.fn();
    dispose = vi.fn();
    forceContextLoss = vi.fn();
    constructor() {
      renderers.push(this);
    }
  }
  return { renderers, FakeRenderer };
});

vi.mock('three', async (importOriginal) => {
  const THREE = await importOriginal<typeof import('three')>();
  return { ...THREE, WebGLRenderer: FakeRenderer };
});

import * as THREE from 'three';
import { SceneManager } from '../src/world/SceneManager.ts';
import { applyShadows, buildZone, countShadowCasters, type SceneZone } from '../src/world/zones.ts';
import { MOBILE_MAX_WIDTH, PLAYER_KEY, renderPreset } from '../src/world/constants.ts';
import { disposeTextures } from '../src/world/textures.ts';
import { disposeCaches } from '../src/world/builders.ts';

/** A do-nothing 2D context: every property is callable and returns itself. */
function fakeCtx(): unknown {
  const target = function () {} as unknown as object;
  const p: unknown = new Proxy(target, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : p),
    set: () => true,
    apply: () => p,
  });
  return p;
}

let ctxAvailable = true;
const origGetContext = HTMLCanvasElement.prototype.getContext;

beforeEach(() => {
  ctxAvailable = true;
  renderers.length = 0;
  HTMLCanvasElement.prototype.getContext = function (type: string) {
    return type === '2d' && ctxAvailable ? fakeCtx() : null;
  } as typeof HTMLCanvasElement.prototype.getContext;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = origGetContext;
  vi.unstubAllGlobals();
  disposeTextures();
  disposeCaches();
});

const ZONES: SceneZone[] = ['farm', 'woods', 'crypt', 'peak', 'vault'];

describe('mobile shadow budget', () => {
  it('each zone has at most ~80 shadow casters (was 579 in Woods / 496 in Farm)', () => {
    for (const zone of ZONES) {
      const env = buildZone(zone);
      const casters = countShadowCasters(env.group);
      expect(casters, zone).toBeLessThanOrEqual(80);
      expect(casters, zone).toBeGreaterThan(0); // key objects still cast
    }
  });

  it('resource trees / rocks and buildings cast; decor, flames and instanced scatter do not', () => {
    const env = buildZone('farm');
    for (const n of env.nodes.filter((x) => x.kind !== 'fish')) expect(countShadowCasters(n.root), n.key).toBeGreaterThan(0);
    for (const n of env.nodes.filter((x) => x.kind === 'fish')) expect(countShadowCasters(n.root), n.key).toBe(0);
    let instancedCount = 0;
    env.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if ((m as THREE.InstancedMesh).isInstancedMesh) {
        instancedCount++;
        expect(m.castShadow).toBe(false);
      }
      if (m.isMesh && (m.material as THREE.Material) instanceof THREE.MeshBasicMaterial) expect(m.castShadow).toBe(false);
    });
    expect(instancedCount).toBeGreaterThanOrEqual(3); // flowers + pebbles + reeds
  });

  it('caster flags inherit and can be overridden', () => {
    const root = new THREE.Group();
    const flagged = new THREE.Group();
    flagged.userData.castShadow = true;
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
    const b = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
    b.userData.castShadow = false;
    const loose = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
    flagged.add(a, b);
    root.add(flagged, loose);
    applyShadows(root);
    expect([a.castShadow, b.castShadow, loose.castShadow]).toEqual([true, false, false]);
    expect(loose.receiveShadow).toBe(true);
  });
});

describe('render preset', () => {
  it('phones / tablets cap the pixel ratio at 1.5 with a 512 shadow map', () => {
    expect(renderPreset({ coarsePointer: true, width: 1024, devicePixelRatio: 3 })).toEqual({ mobile: true, pixelRatio: 1.5, shadowMapSize: 512 });
    expect(renderPreset({ coarsePointer: false, width: MOBILE_MAX_WIDTH - 1, devicePixelRatio: 2 })).toMatchObject({ mobile: true, pixelRatio: 1.5 });
    expect(renderPreset({ coarsePointer: true, width: 390, devicePixelRatio: 1 }).pixelRatio).toBe(1);
  });

  it('desktop keeps a 1024 shadow map and up to 2x pixel ratio', () => {
    expect(renderPreset({ coarsePointer: false, width: 1440, devicePixelRatio: 3 })).toEqual({ mobile: false, pixelRatio: 2, shadowMapSize: 1024 });
    expect(renderPreset({ coarsePointer: false, width: 1440, devicePixelRatio: Number.NaN }).pixelRatio).toBe(1);
  });

  it('SceneManager applies the mobile preset on touch devices', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)', media: q }));
    vi.stubGlobal('devicePixelRatio', 3);
    const host = document.createElement('div');
    const sm = new SceneManager(host);
    expect(renderers[0].pixelRatio).toBe(1.5);
    expect((sm as unknown as { sun: THREE.DirectionalLight }).sun.shadow.mapSize.x).toBe(512);
    sm.dispose();
  });
});

describe('SceneManager construction is exception-safe', () => {
  it('a failing CanvasTexture disposes the renderer and removes the canvas before rethrowing', () => {
    ctxAvailable = false; // procedural textures cannot get a 2D context
    const host = document.createElement('div');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    expect(() => new SceneManager(host)).toThrow(/2D canvas/);
    expect(renderers).toHaveLength(1);
    expect(renderers[0].dispose).toHaveBeenCalledTimes(1);
    expect(renderers[0].forceContextLoss).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBeNull();
    expect(host.childElementCount).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });

  it('a healthy construction keeps the canvas until dispose()', () => {
    const host = document.createElement('div');
    const sm = new SceneManager(host);
    expect(host.querySelector('canvas')).toBe(renderers[0].domElement);
    sm.dispose();
    expect(host.querySelector('canvas')).toBeNull();
    expect(renderers[0].forceContextLoss).toHaveBeenCalledTimes(1);
  });
});

type Internals = {
  actors: Map<string, { path: { x: number; z: number }[]; pos: THREE.Vector3 }>;
  goal: { key: string | null } | null;
  actionActive: boolean;
  tick(dt: number): void;
  walkPlayer(to: { x: number; z: number }, key: string | null): void;
};

describe('Flee / Stop halts the walking player', () => {
  function scene() {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined, onArrive: () => undefined });
    sm.setZone('farm');
    sm.setEntities([{ key: 'm1', kind: 'monster', monsterId: 'cow', name: 'Cow' }]);
    const int = sm as unknown as Internals;
    const player = int.actors.get(PLAYER_KEY)!;
    return { sm, int, player };
  }

  it('Stop while walking to a resource clears the waypoints and the tool', () => {
    const { sm, int, player } = scene();
    sm.setActivity({ spot: 'res:farm:iron_rock', action: 'mine' }); // across the river
    expect(player.path.length).toBeGreaterThan(0);
    int.tick(0.05);
    sm.setActivity(null);
    expect(player.path).toEqual([]);
    expect(int.goal).toBeNull();
    expect(int.actionActive).toBe(false);
    const at = player.pos.clone();
    for (let i = 0; i < 20; i++) int.tick(0.05);
    expect(player.pos.distanceTo(at)).toBeLessThan(1e-6);
    sm.dispose();
  });

  it('Stop after arriving puts the gathering tool away', () => {
    const { sm, int } = scene();
    sm.setActivity({ spot: 'res:farm:copper_rock', action: 'mine' });
    for (let i = 0; i < 200 && !int.actionActive; i++) int.tick(0.05);
    expect(int.actionActive).toBe(true);
    sm.setActivity(null);
    expect(int.actionActive).toBe(false);
    sm.dispose();
  });

  it('Flee while walking to a monster clears the waypoints', () => {
    const { sm, int, player } = scene();
    player.pos.set(-10, 0, 8);
    sm.setTarget('m1');
    expect(int.goal?.key).toBe('m1');
    expect(player.path.length).toBeGreaterThan(0);
    int.tick(0.05);
    sm.setTarget(null);
    expect(player.path).toEqual([]);
    expect(int.goal).toBeNull();
    sm.dispose();
  });

  it('keeps a freshly issued free-walk path (goal key null)', () => {
    const { sm, int, player } = scene();
    sm.setActivity({ spot: 'res:farm:copper_rock', action: 'mine' });
    int.walkPlayer({ x: -5, z: 5 }, null); // ground tap
    sm.setActivity(null); // the game then drops the activity
    sm.setTarget(null);
    expect(int.goal).toMatchObject({ key: null });
    expect(player.path.length).toBeGreaterThan(0);
    sm.dispose();
  });
});
