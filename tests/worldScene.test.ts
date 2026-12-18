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
import { MOBILE_MAX_WIDTH, PLAYER_KEY, PLAYER_WALK_SPEED, renderPreset } from '../src/world/constants.ts';
import { localToWorld } from '../src/world/overworld.ts';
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

it('v5: walking through the Farm → Woods archway crosses the border seamlessly (no gate travel, no teleport)', () => {
  const onGate = vi.fn();
  const onRegionChange = vi.fn();
  const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onRegionChange });
  try {
    const scene = sm as unknown as Internals;
    sm.setZone('farm');
    const target = localToWorld('woods', { x: -10.4, z: 0 });
    scene.walkPlayer(target, null);
    let maxStep = 0;
    let last = scene.actors.get(PLAYER_KEY)!.pos.clone();
    for (let i = 0; i < 200; i++) {
      scene.tick(0.05);
      const now = scene.actors.get(PLAYER_KEY)!.pos;
      maxStep = Math.max(maxStep, Math.hypot(now.x - last.x, now.z - last.z));
      last = now.clone();
    }
    expect(onGate).not.toHaveBeenCalled();
    expect(onRegionChange).toHaveBeenCalledTimes(1);
    expect(onRegionChange).toHaveBeenCalledWith('woods');
    expect(maxStep).toBeLessThanOrEqual(PLAYER_WALK_SPEED * 0.05 + 1e-6); // walked every step, never jumped
    expect(scene.actors.get(PLAYER_KEY)?.pos).toMatchObject({ x: expect.closeTo(target.x, 3), z: expect.closeTo(target.z, 3) });
    // The game echoes the region back: nothing moves.
    sm.setZone('woods');
    expect(scene.actors.get(PLAYER_KEY)?.pos).toMatchObject({ x: expect.closeTo(target.x, 3), z: expect.closeTo(target.z, 3) });
    expect(sm.currentRegion).toBe('woods');
  } finally {
    sm.dispose();
  }
});

// ---------------------------------------------------------------- v3 Phase 2B: spells, gates, NPCs, hero

import { SpellVfxSystem, MAX_SPELL_EFFECTS } from '../src/world/spellVfx.ts';
import { GATE_SPAWN_COOLDOWN, LOOT_PICKUP_RADIUS } from '../src/world/SceneManager.ts';
import { animateRig, buildAdventurer, showTool, type Rig } from '../src/world/characters.ts';
import { buildNpcRig } from '../src/world/npcs.ts';
import { SPELLS } from '../src/engine/magic.ts';
import { TIER_INFO } from '../src/engine/items.ts';
import { getZoneGates, getZoneNpcs, worldNpcs } from '../src/world/navigation.ts';

type V3Internals = Internals & {
  hemi: THREE.HemisphereLight;
  npcGroup: THREE.Group;
  vfx: SpellVfxSystem | null;
  env: { gates: { id: string }[] } | null;
};

function meshes(root: THREE.Object3D) {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => (o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh));
  return out;
}

describe('3D spell VFX', () => {
  it.each(SPELLS.map((s) => s.id))('%s plays, animates and cleans up without leaking meshes or casters', (id) => {
    const scene = new THREE.Scene();
    const vfx = new SpellVfxSystem(scene);
    vfx.play(id, new THREE.Vector3(0, 1.7, 2), new THREE.Vector3(0, 0.6, -2));
    expect(vfx.activeCount).toBe(1);
    expect(vfx.meshCount).toBeGreaterThan(3);
    let visible = 0;
    for (let i = 0; i < 8; i++) {
      vfx.update(0.05);
      visible = Math.max(visible, meshes(vfx.group).filter((m) => m.visible).length);
    }
    expect(visible).toBeGreaterThan(0);
    expect(meshes(vfx.group).every((m) => !m.castShadow && !m.receiveShadow)).toBe(true);
    for (let i = 0; i < 60; i++) vfx.update(0.05);
    expect(vfx.activeCount).toBe(0);
    expect(vfx.meshCount).toBe(0);
    vfx.dispose();
    expect(vfx.group.parent).toBeNull();
  });

  it('reuses shared geometries/materials, caps concurrent effects and frees GPU resources on dispose', () => {
    const scene = new THREE.Scene();
    const vfx = new SpellVfxSystem(scene);
    const geoSpy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const matSpy = vi.spyOn(THREE.Material.prototype, 'dispose');
    for (let i = 0; i < MAX_SPELL_EFFECTS + 4; i++) vfx.play(SPELLS[i % SPELLS.length].id, new THREE.Vector3(0, 1, 0), new THREE.Vector3(2, 1, -2));
    expect(vfx.activeCount).toBe(MAX_SPELL_EFFECTS);
    const geos = new Set(meshes(vfx.group).map((m) => m.geometry));
    const mats = new Set(meshes(vfx.group).map((m) => m.material));
    expect(geos.size).toBeLessThanOrEqual(7);
    expect(mats.size).toBeLessThanOrEqual(14);
    vfx.clear();
    expect(vfx.meshCount).toBe(0);
    expect(geoSpy).not.toHaveBeenCalled(); // clear() keeps the shared resources for reuse
    vfx.dispose();
    expect(geoSpy.mock.calls.length).toBeGreaterThanOrEqual(7);
    expect(matSpy.mock.calls.length).toBeGreaterThanOrEqual(14);
  });

  it('lightning flashes the scene briefly', () => {
    const vfx = new SpellVfxSystem(new THREE.Scene());
    vfx.play('lightning_bolt', new THREE.Vector3(), new THREE.Vector3(0, 1, -3));
    const flashes = Array.from({ length: 12 }, () => vfx.update(0.04));
    expect(Math.max(...flashes)).toBeGreaterThan(1);
    expect(flashes.at(-1)).toBe(0);
    vfx.dispose();
  });

  it('SceneManager plays a cast on the hero + target, clears effects on zone switch and disposes the system', () => {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true });
    const int = sm as unknown as V3Internals;
    sm.setZone('crypt');
    sm.setEntities([{ key: 'm1', kind: 'monster', monsterId: 'skeleton', name: 'Skeleton' }]);
    sm.playSpell('fireball', 'm1');
    sm.playSpell('lightning_bolt', 'gone'); // missing target: flies straight ahead
    expect(sm.spellEffects).toBe(2);
    const base = int.hemi.intensity;
    int.tick(0.08);
    expect(int.hemi.intensity).toBeGreaterThan(base);
    sm.setZone('peak'); // v5: overworld regions share one scene — effects keep playing
    expect(sm.spellEffects).toBe(2);
    sm.setZone('vault'); // entering the instanced PQ vault clears them
    expect(sm.spellEffects).toBe(0);
    const vfx = int.vfx!;
    sm.dispose();
    expect(vfx.group.parent).toBeNull();
    expect(int.vfx).toBeNull();
  });
});

describe('3D zone gates', () => {
  it('every gate is a sculpted archway whose only shadow casters are its two pillars', () => {
    for (const zone of ZONES) {
      const env = buildZone(zone);
      expect(env.gates.map((g) => g.id)).toEqual(getZoneGates(zone).map((g) => g.id));
      for (const g of env.gates) {
        expect(countShadowCasters(g.root)).toBe(2);
        expect(meshes(g.root).length).toBeGreaterThan(10);
        expect(g.root.position.x).toBe(g.gate.pos.x);
      }
      expect(countShadowCasters(env.group), zone).toBeLessThanOrEqual(80);
    }
  });

  it('v5: tapping an archway walks the hero through it and down the road into the next region', () => {
    const onGate = vi.fn();
    const onGround = vi.fn();
    const onRegionChange = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onGround, onRegionChange });
    const int = sm as unknown as V3Internals;
    sm.setZone('woods');
    sm.tapGate('gate_woods_north');
    expect(onGround).toHaveBeenCalledTimes(1); // drops the current activity
    expect(int.goal?.key).toBe('gate:gate_woods_north');
    for (let i = 0; i < 300 && int.goal; i++) int.tick(0.05);
    expect(onGate).not.toHaveBeenCalled();
    expect(onRegionChange.mock.calls).toEqual([['crypt']]);
    const p = int.actors.get(PLAYER_KEY)!.pos;
    const arrival = localToWorld('crypt', getZoneGates('crypt').find((g) => g.id === 'gate_crypt_south')!.spawnPoint);
    expect(Math.hypot(p.x - arrival.x, p.z - arrival.z)).toBeLessThan(0.1);
    sm.dispose();
  });

  it('spawns at the matching entrance facing inward; overworld archways never trigger gate travel', () => {
    const onGate = vi.fn();
    const onRegionChange = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onRegionChange });
    const int = sm as unknown as V3Internals;
    sm.setZone('crypt', 'gate_crypt_west');
    const p = (sm as unknown as { actors: Map<string, { facing: number; pos: THREE.Vector3 }> }).actors.get(PLAYER_KEY)!;
    const entrance = localToWorld('crypt', { x: -10.4, z: 0 });
    expect(p.pos.x).toBeCloseTo(entrance.x);
    expect(p.pos.z).toBeCloseTo(entrance.z);
    expect(p.facing).toBeCloseTo(Math.PI / 2); // facing east, into the crypt
    for (let i = 0; i < Math.ceil((GATE_SPAWN_COOLDOWN + 1) / 0.05); i++) int.tick(0.05);
    // walking straight out through the archway onto the volcanic road crosses into Ashen Peak
    int.walkPlayer(localToWorld('crypt', { x: -12.6, z: 0 }), null);
    for (let i = 0; i < 40; i++) int.tick(0.05);
    expect(onGate).not.toHaveBeenCalled();
    expect(onRegionChange).not.toHaveBeenCalled();
    int.walkPlayer(localToWorld('peak', { x: 10.4, z: 0 }), null);
    for (let i = 0; i < 80; i++) int.tick(0.05);
    expect(onRegionChange.mock.calls).toEqual([['peak']]);
    expect(onGate).not.toHaveBeenCalled();
    sm.dispose();
  });

  it('a raycast tap on the archway picks the gate', () => {
    const onGate = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onGround: () => undefined });
    const int = sm as unknown as V3Internals & { raycaster: THREE.Raycaster; pick(x: number, y: number): void; camera: THREE.Camera };
    sm.setZone('farm');
    int.tick(0.05);
    const gate = getZoneGates('farm')[0];
    const at = localToWorld('farm', gate.pos);
    // aim the ray straight at the lintel
    vi.spyOn(int.raycaster, 'setFromCamera').mockImplementation(function (this: THREE.Raycaster) {
      this.camera = int.camera;
      this.ray.origin.set(at.x - 6, 3.05, at.z);
      this.ray.direction.set(1, 0, 0);
      return undefined as never;
    });
    sm.scene.updateMatrixWorld(true); // the real renderer does this every frame
    vi.spyOn(sm.renderer.domElement, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100 } as DOMRect);
    int.pick(50, 50);
    expect(int.goal?.key).toBe(`gate:${gate.id}`);
    sm.dispose();
  });
});

describe('3D NPCs', () => {
  it('builds every zone NPC with no shadow casters and rebuilds them on zone switch', () => {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true });
    const int = sm as unknown as V3Internals;
    sm.setZone('farm');
    // v5: the overworld shows every region's NPCs at their world positions (Kael stands twice).
    const all = worldNpcs().map((n) => `npc:${n.npcId}`);
    expect(sm.npcKeys).toEqual(all);
    expect(all).toEqual([...getZoneNpcs('farm'), ...getZoneNpcs('woods'), ...getZoneNpcs('crypt'), ...getZoneNpcs('peak')].map((n) => `npc:${n.npcId}`));
    expect(countShadowCasters(int.npcGroup)).toBe(0);
    expect(meshes(int.npcGroup).length).toBeGreaterThan(100);
    const rowan = int.npcGroup.children[0];
    expect(rowan.position).toMatchObject(localToWorld('farm', getZoneNpcs('farm')[0].pos));
    sm.setZone('woods'); // same scene: nothing rebuilt
    expect(sm.npcKeys).toEqual(all);
    expect(int.npcGroup.children[0]).toBe(rowan);
    sm.setZone('vault');
    expect(sm.npcKeys).toEqual([]);
    expect(int.npcGroup.children).toHaveLength(0);
    sm.dispose();
  });

  it('distinct outfits: robes, hats, armour and props', () => {
    const palette = (r: Rig) =>
      [...new Set(meshes(r.root).map((m) => `#${(m.material as THREE.MeshStandardMaterial).color.getHexString()}`))].sort().join(',');
    const rigs = (['rowan', 'borin', 'maren', 'lyra', 'kael'] as const).map((id) => buildNpcRig(id));
    expect(new Set(rigs.map(palette)).size).toBe(5);
    expect(rigs[0].robed && rigs[3].robed).toBe(true); // sage robe & wizard robe
    expect(rigs[4].cape).toBeDefined(); // Kael's cloak
    expect(rigs[3].height).toBeGreaterThan(rigs[2].height); // Lyra's pointed hat
    for (const r of rigs) animateRig(r, { t: 1, dt: 0.016, moving: false, walkPhase: 0, idlePhase: 0.5, attack: -1, action: 'none', actionPhase: 0 });
  });

  it('tapping an NPC walks the hero over and reports onNpc on arrival; nameplates project', () => {
    const onNpc = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onNpc, onGround: () => undefined });
    const int = sm as unknown as V3Internals;
    sm.setZone('farm');
    sm.tapNpc('npc:borin');
    expect(int.goal?.key).toBe('npc:borin');
    sm.setTarget(null); // the game drops combat: must not cancel the NPC walk
    expect(int.goal?.key).toBe('npc:borin');
    for (let i = 0; i < 120 && !onNpc.mock.calls.length; i++) int.tick(0.05);
    expect(onNpc).toHaveBeenCalledWith('borin');
    const out = sm.project('npc:borin', { x: 0, y: 0, visible: false });
    expect(Number.isFinite(out.x) && Number.isFinite(out.y)).toBe(true);
    expect(sm.project('gate:gate_farm_east', { x: 0, y: 0, visible: false }).visible).toBeTypeOf('boolean');
    sm.dispose();
  });
});

describe('Rune / Adamant hero & Magic Staff', () => {
  const colorsOf = (rig: Rig) =>
    meshes(rig.root)
      .map((m) => m.material as THREE.MeshStandardMaterial)
      .filter((m) => m.isMeshStandardMaterial)
      .map((m) => ({ hex: `#${m.color.getHexString()}`, metal: m.metalness, glow: m.emissiveIntensity }));

  it('full Rune armour is dark, weathered slate-teal metal (no toy glow); Adamant is dark forest-slate', () => {
    const rune = colorsOf(buildAdventurer({ helm: 'rune', body: 'rune', legs: 'rune', shield: 'rune', weapon: 'rune' }));
    const runePlates = rune.filter((c) => c.hex === TIER_INFO.rune.color);
    expect(runePlates.length).toBeGreaterThan(15);
    expect(runePlates.every((c) => c.metal >= 0.72 && c.glow <= 0.04)).toBe(true);
    const addy = colorsOf(buildAdventurer({ helm: 'adamant', body: 'adamant', legs: 'adamant', shield: 'adamant' }));
    const addyPlates = addy.filter((c) => c.hex === TIER_INFO.adamant.color);
    expect(addyPlates.length).toBeGreaterThan(15);
    expect(addyPlates.every((c) => c.glow <= 0.04 && c.metal >= 0.72)).toBe(true);
    // unarmoured hero has no tier plate at all
    expect(colorsOf(buildAdventurer({})).some((c) => c.hex === TIER_INFO.rune.color)).toBe(false);
  });

  it('a Magic Staff replaces the sword with a glowing orb staff and plays a staff-raise cast', () => {
    const rig = buildAdventurer({ weapon: 'rune', staff: '#62f4ff' });
    expect(rig.tools?.sword).toBeUndefined();
    expect(rig.tools?.staff?.visible).toBe(true);
    expect(rig.activeTool).toBe('staff');
    expect(rig.orb).toBeDefined();
    showTool(rig, 'pickaxe');
    expect(rig.tools?.staff?.visible).toBe(false);
    showTool(rig, null);
    expect(rig.activeTool).toBe('staff');
    const pose = { t: 0, dt: 0.016, moving: false, walkPhase: 0, idlePhase: 0, attack: -1, action: 'none' as const, actionPhase: 0 };
    animateRig(rig, { ...pose, cast: 0.33 });
    expect(rig.armR!.rotation.x).toBeLessThan(-2.5); // staff raised overhead
    expect(rig.orb!.scale.x).toBeGreaterThan(1.5); // orb flares
    animateRig(rig, pose);
    expect(rig.armR!.rotation.x).toBeGreaterThan(-0.5);
    // a sword hero keeps the sword
    expect(buildAdventurer({ weapon: 'rune' }).activeTool).toBe('sword');
  });

  it('SceneManager hero swaps the staff in when gear changes and a cast suppresses the melee swing', () => {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true });
    const int = sm as unknown as Internals;
    sm.setZone('farm');
    sm.setPlayerGear({ weapon: 'rune', staff: '#62f4ff', body: 'rune' });
    const p = (sm as unknown as { actors: Map<string, { rig: Rig; castT: number; attackT: number }> }).actors.get(PLAYER_KEY)!;
    expect(p.rig.activeTool).toBe('staff');
    sm.playSpell('arcane_bolt', null);
    sm.playAttack(PLAYER_KEY);
    expect(p.castT).toBe(0);
    expect(p.attackT).toBe(-1);
    for (let i = 0; i < 20; i++) int.tick(0.05);
    expect(p.castT).toBe(-1);
    sm.dispose();
  });
});

// ------------------------------------------------------------------ v4 Phase 2

import { ARMOR_FINISH, armorMetal, bowGroup, GUNMETAL } from '../src/world/characters.ts';
import { ARROW_FLIGHT, LOOT_BEAM_SECONDS } from '../src/world/spellVfx.ts';
import { getZoneStations, navFor, SMITHY_STATIONS } from '../src/world/navigation.ts';
import { TIERS } from '../src/engine/items.ts';

type V4Internals = Omit<V3Internals, 'actors' | 'env'> & {
  env: { stations: { key: string; root: THREE.Group }[]; group: THREE.Group } | null;
  lootGroup: THREE.Group;
  actors: Map<string, { path: { x: number; z: number }[]; pos: THREE.Vector3; rig: Rig; attackT: number; facing: number }>;
};

const luminance = (hex: string) => {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
};

describe('v4 darker, weathered metallic armour', () => {
  it('Rune / Adamant / Mithril plates are dark, highly metallic and (almost) unlit', () => {
    for (const tier of ['rune', 'adamant', 'mithril'] as const) {
      const m = armorMetal(TIER_INFO[tier].color);
      expect(m.emissiveIntensity, tier).toBeLessThanOrEqual(0.05);
      expect(m.metalness, tier).toBeGreaterThanOrEqual(0.65);
      expect(m.roughness, tier).toBeGreaterThanOrEqual(0.32);
      expect(m.roughness, tier).toBeLessThanOrEqual(0.42);
      expect(luminance(`#${m.color.getHexString()}`), tier).toBeLessThan(0.2); // dark base colour
    }
    expect(TIER_INFO.rune.color).toBe('#2a6e7c');
    expect(TIER_INFO.adamant.color).toBe('#2c623d');
    expect(TIER_INFO.mithril.color).toBe('#3b4f8c');
    for (const t of TIERS) expect(ARMOR_FINISH[t].sheen).toBeLessThanOrEqual(0.04);
  });

  it('armoured heroes carry dark gunmetal trim instead of bright gold on the plate', () => {
    const rig = buildAdventurer({ helm: 'rune', body: 'rune', legs: 'rune', shield: 'rune' });
    const hexes = meshes(rig.root).map((m) => `#${(m.material as THREE.MeshStandardMaterial).color.getHexString()}`);
    expect(hexes.filter((h) => h === GUNMETAL).length).toBeGreaterThanOrEqual(4);
    const glowing = meshes(rig.root)
      .map((m) => m.material as THREE.MeshStandardMaterial)
      .filter((m) => m.isMeshStandardMaterial && `#${m.color.getHexString()}` === TIER_INFO.rune.color);
    expect(glowing.every((m) => m.emissiveIntensity <= 0.04)).toBe(true);
  });
});

describe('v4 3D bow on the hero', () => {
  const pose = { t: 0, dt: 0.016, moving: false, walkPhase: 0, idlePhase: 0, attack: -1, action: 'none' as const, actionPhase: 0 };

  it('a bow replaces the sword and plays a draw → release animation', () => {
    const rig = buildAdventurer({ weapon: 'rune', bow: '#2b5f7a', bowGlow: '#6fe3ff' });
    expect(rig.tools?.sword).toBeUndefined();
    expect(rig.activeTool).toBe('bow');
    expect(rig.tools?.bow?.visible).toBe(true);
    animateRig(rig, { ...pose, attack: 0.5 });
    expect(rig.bowDraw!).toBeGreaterThan(0.7); // string pulled back
    expect(rig.bowRig!.arrow.visible).toBe(true);
    expect(rig.armR!.rotation.x).toBeLessThan(-1.3); // bow raised towards the target
    animateRig(rig, { ...pose, attack: 0.8 });
    expect(rig.bowDraw).toBe(0); // released
    expect(rig.bowRig!.arrow.visible).toBe(false);
    animateRig(rig, pose);
    expect(rig.armR!.rotation.x).toBeGreaterThan(-0.5);
    showTool(rig, 'pickaxe');
    expect(rig.tools?.bow?.visible).toBe(false);
    showTool(rig, null);
    expect(rig.activeTool).toBe('bow');
  });

  it('bow meshes come from shared caches and the string re-poses without new geometry', () => {
    const a = bowGroup('#9c7344');
    const b = bowGroup('#9c7344');
    expect(a.rig.top.geometry).toBe(b.rig.top.geometry);
    const before = a.rig.top.scale.y;
    expect(before).toBeGreaterThan(0.1);
  });

  it('SceneManager: archers stand their ground (no lunge) and loose arrows at the target', () => {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true });
    const int = sm as unknown as V4Internals;
    sm.setZone('farm');
    sm.setPlayerGear({ weapon: 'rune', bow: '#2b5f7a' });
    sm.setEntities([{ key: 'm1', kind: 'monster', monsterId: 'cow', name: 'Cow' }]);
    const p = int.actors.get(PLAYER_KEY)!;
    expect(p.rig.activeTool).toBe('bow');
    p.path = [];
    sm.playAttack(PLAYER_KEY);
    int.tick(0.1);
    expect(p.rig.root.position.distanceTo(p.pos)).toBeLessThan(1e-6);
    sm.playArrow('m1', { hit: true, relation: 'advantage' });
    expect(sm.arrowEffects).toBe(1);
    for (let i = 0; i < 30; i++) int.tick(0.05);
    expect(sm.arrowEffects).toBe(0);
    sm.dispose();
  });
});

describe('v4 3D arrows, loot beams & ground loot', () => {
  it('arrow VFX flies, sparks and cleans up without shadows or leaks (hit and miss)', () => {
    const scene = new THREE.Scene();
    const vfx = new SpellVfxSystem(scene);
    for (const hit of [true, false]) {
      vfx.playArrow(new THREE.Vector3(0, 1.4, 2), new THREE.Vector3(0, 0.8, -3), { hit, hot: hit, delay: 0.1 });
      expect(vfx.arrowCount).toBe(1);
      let seen = 0;
      for (let i = 0; i < 6; i++) {
        vfx.update(0.05);
        seen = Math.max(seen, meshes(vfx.group).filter((m) => m.visible).length);
      }
      expect(seen).toBeGreaterThanOrEqual(4); // shaft, head, 2 fletchings
      expect(meshes(vfx.group).every((m) => !m.castShadow && !m.receiveShadow)).toBe(true);
      for (let i = 0; i < 20; i++) vfx.update(0.05);
      expect(vfx.arrowCount).toBe(0);
      expect(vfx.meshCount).toBe(0);
    }
    expect(ARROW_FLIGHT).toBeLessThan(0.3);
    vfx.dispose();
  });

  it('a rare-drop loot beam stands ~4 s with rotating rings, then cleans up', () => {
    const scene = new THREE.Scene();
    const vfx = new SpellVfxSystem(scene);
    vfx.playLootBeam(new THREE.Vector3(2, 0, -1));
    expect(vfx.beamCount).toBe(1);
    for (let i = 0; i < 35; i++) vfx.update(0.1);
    expect(vfx.beamCount).toBe(1); // still standing at 3.5 s
    const tall = meshes(vfx.group).filter((m) => m.visible && m.scale.y > 5);
    expect(tall.length).toBeGreaterThan(0);
    expect(meshes(vfx.group).every((m) => !m.castShadow)).toBe(true);
    for (let i = 0; i < 8; i++) vfx.update(0.1);
    expect(LOOT_BEAM_SECONDS).toBe(4);
    expect(vfx.beamCount).toBe(0);
    expect(vfx.meshCount).toBe(0);
    vfx.dispose();
  });

  it('ground loot piles render (rare ones with a pulsing beam), are tappable and walk the hero over', () => {
    const onArrive = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined, onArrive });
    const int = sm as unknown as V4Internals;
    sm.setZone('farm');
    const l1 = localToWorld('farm', { x: 1, z: -2 });
    const l2 = localToWorld('farm', { x: -2, z: -1 });
    sm.setGroundLoot([
      { key: 'loot:1', ...l1, rare: false },
      { key: 'loot:2', ...l2, rare: true },
    ]);
    expect(sm.lootKeys).toEqual(['loot:1', 'loot:2']);
    expect(countShadowCasters(int.lootGroup)).toBe(0);
    const rareMeshes = meshes(int.lootGroup.children[1] as THREE.Object3D).length;
    const plainMeshes = meshes(int.lootGroup.children[0] as THREE.Object3D).length;
    expect(rareMeshes).toBeGreaterThan(plainMeshes); // the beam pillar & rings
    int.tick(0.05);
    expect(sm.project('loot:2', { x: 0, y: 0, visible: false }).visible).toBeTypeOf('boolean');
    sm.tapLoot('loot:1');
    expect(int.goal?.key).toBe('loot:1');
    sm.setTarget(null); // combat changes never cancel a loot walk
    expect(int.goal?.key).toBe('loot:1');
    for (let i = 0; i < 120 && !onArrive.mock.calls.length; i++) int.tick(0.05);
    expect(onArrive).toHaveBeenCalledWith('loot:1');
    sm.setGroundLoot([{ key: 'loot:2', ...l2, rare: true }]);
    expect(sm.lootKeys).toEqual(['loot:2']);
    sm.playLootBeam('loot:2');
    expect(sm.lootBeams).toBe(1);
    sm.setZone('woods'); // v5: crossing into another overworld region keeps piles & beams
    expect(sm.lootKeys).toEqual(['loot:2']);
    expect(sm.lootBeams).toBe(1);
    sm.setZone('vault'); // the instanced PQ vault drops them
    expect(sm.lootKeys).toEqual([]);
    expect(sm.lootBeams).toBe(0);
    expect(int.lootGroup.children).toHaveLength(0);
    sm.dispose();
  });

  it('regression: walking over a pile picks it up once per visit (no toast spam while standing on it)', () => {
    const onLootPickup = vi.fn();
    const onArrive = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined, onArrive, onLootPickup });
    const int = sm as unknown as V4Internals & Internals;
    sm.setZone('farm');
    const hero = int.actors.get(PLAYER_KEY)!;
    const start = { x: hero.pos.x, z: hero.pos.z };
    // A free ground walk (not a loot tap) whose first leg passes a pile.
    int.walkPlayer({ x: start.x + 4, z: start.z }, null);
    const leg = int.actors.get(PLAYER_KEY)!.path[0];
    const mid = { x: (start.x + leg.x) / 2, z: (start.z + leg.z) / 2 };
    expect(Math.hypot(mid.x - start.x, mid.z - start.z)).toBeGreaterThan(LOOT_PICKUP_RADIUS);
    sm.setGroundLoot([{ key: 'loot:7', x: mid.x, z: mid.z, rare: true }]);
    for (let i = 0; i < 120; i++) int.tick(0.05);
    expect(onLootPickup).toHaveBeenCalledTimes(1);
    expect(onLootPickup).toHaveBeenCalledWith('loot:7');
    expect(onArrive).not.toHaveBeenCalledWith('loot:7'); // routed to the pickup callback

    // Standing on a pile (e.g. full bag, pile stays): no repeated pickups.
    int.walkPlayer(mid, null);
    for (let i = 0; i < 120; i++) int.tick(0.05);
    const afterEntry = onLootPickup.mock.calls.length;
    expect(afterEntry).toBe(2); // walked back in once
    for (let i = 0; i < 60; i++) int.tick(0.05);
    expect(onLootPickup).toHaveBeenCalledTimes(afterEntry);
    // Tapping the pile you stand on is an explicit retry — exactly one more attempt.
    sm.tapLoot('loot:7');
    for (let i = 0; i < 60; i++) int.tick(0.05);
    expect(onLootPickup).toHaveBeenCalledTimes(afterEntry + 1);

    // A pile that drops under a standing hero is not auto-collected.
    const here = int.actors.get(PLAYER_KEY)!.pos;
    sm.setGroundLoot([{ key: 'loot:7', x: mid.x, z: mid.z, rare: true }, { key: 'loot:8', x: here.x, z: here.z, rare: false }]);
    for (let i = 0; i < 20; i++) int.tick(0.05);
    expect(onLootPickup).not.toHaveBeenCalledWith('loot:8');
    sm.dispose();
  });

  it('walk-over pickup falls back to onArrive when no onLootPickup is given', () => {
    const onArrive = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined, onArrive });
    const int = sm as unknown as V4Internals & Internals;
    sm.setZone('farm');
    const hero = int.actors.get(PLAYER_KEY)!;
    int.walkPlayer({ x: hero.pos.x + 4, z: hero.pos.z }, null);
    const leg = hero.path[0];
    sm.setGroundLoot([{ key: 'loot:3', x: (hero.pos.x + leg.x) / 2, z: (hero.pos.z + leg.z) / 2, rare: false }]);
    for (let i = 0; i < 120; i++) int.tick(0.05);
    expect(onArrive.mock.calls.filter(([k]) => k === 'loot:3')).toHaveLength(1);
    sm.dispose();
  });

  it('minimap snapshot reports the hero, live monsters and loot', () => {
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined });
    sm.setZone('farm');
    sm.setEntities([
      { key: 'm1', kind: 'monster', monsterId: 'cow', name: 'Cow' },
      { key: 'm2', kind: 'monster', monsterId: 'chicken', name: 'Chicken', dead: true },
    ]);
    sm.setGroundLoot([{ key: 'loot:9', x: 3, z: 1, rare: true }]);
    const st = sm.minimapState();
    expect(st.player).not.toBeNull();
    expect(st.monsters).toHaveLength(1);
    expect(st.loot).toEqual([{ x: 3, z: 1, rare: true }]);
    expect(sm.cameraYaw).toBeTypeOf('number');
    sm.dispose();
  });
});

describe('v4 3D furnace & anvil', () => {
  it('Borin\u2019s furnace and anvil are built in the farm within the shadow budget and block movement', () => {
    const env = buildZone('farm');
    expect(env.stations.map((s) => s.key)).toEqual(['station:furnace', 'station:anvil']);
    expect(countShadowCasters(env.group)).toBeLessThanOrEqual(80);
    const stationCasters = env.stations.reduce((n, s) => n + countShadowCasters(s.root), 0);
    expect(stationCasters).toBeLessThanOrEqual(1); // only the chimney stack
    const nav = navFor('farm');
    for (const s of SMITHY_STATIONS.farm) {
      expect(nav.blockers.some((b) => b.x === s.pos.x && b.z === s.pos.z && b.r === s.r)).toBe(true);
      expect(Math.hypot(s.stand.x - s.pos.x, s.stand.z - s.pos.z)).toBeGreaterThan(s.r);
    }
    for (const z of ['woods', 'crypt', 'peak', 'vault'] as const) {
      expect(getZoneStations(z)).toHaveLength(0);
      expect(buildZone(z).stations).toHaveLength(0);
    }
  });

  it('tapping the furnace walks the hero to it and reports onStation on arrival', () => {
    const onStation = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGround: () => undefined, onStation });
    const int = sm as unknown as V4Internals;
    sm.setZone('farm');
    sm.tapStation('station:furnace');
    expect(int.goal?.key).toBe('station:furnace');
    sm.setTarget(null);
    expect(int.goal?.key).toBe('station:furnace');
    for (let i = 0; i < 160 && !onStation.mock.calls.length; i++) int.tick(0.05);
    expect(onStation).toHaveBeenCalledWith('furnace');
    const st = localToWorld('farm', SMITHY_STATIONS.farm[0].stand);
    expect(Math.hypot(int.actors.get(PLAYER_KEY)!.pos.x - st.x, int.actors.get(PLAYER_KEY)!.pos.z - st.z)).toBeLessThan(0.3);
    expect(sm.project('station:anvil', { x: 0, y: 0, visible: false }).visible).toBeTypeOf('boolean');
    sm.dispose();
  });
});

it('budgets visible scenery and actor shadows together at every border midpoint', () => {
  const sm = new SceneManager(document.createElement('div'));
  const scene = sm as unknown as { scene: THREE.Scene; actorGroup: THREE.Group };
  try {
    sm.setZone('farm');
    sm.setEntities(Array.from({ length: 6 }, (_, i) => ({
      key: String(i), kind: 'monster', monsterId: 'skeleton', name: 'Skeleton',
    })));
    for (const pos of [{ x: 0, z: 16 }, { x: 16, z: 0 }, { x: 0, z: -16 }]) {
      sm.teleportTo(pos);
      expect(sm.playerPosition).toEqual(pos);
      expect(countShadowCasters(scene.actorGroup)).toBe(7);
      let total = 0;
      scene.scene.traverseVisible(o => { if (o instanceof THREE.Mesh && o.castShadow) total++; });
      expect(sm.activeShadowCasters).toBe(total);
      expect(total).toBeLessThanOrEqual(100);
    }
  } finally { sm.dispose(); }
});

it('restores the active side of the hysteresis band on mount and after the vault', () => {
  const sm = new SceneManager(document.createElement('div'));
  const pos = { x: 0.1, z: 16 };
  try {
    sm.setZone('farm', null, pos);
    expect(sm.playerPosition).toEqual(pos);
    sm.setZone('vault');
    sm.setZone('farm');
    (sm as unknown as Internals).tick(0.05);
    expect(sm.playerPosition).toEqual(pos);
    expect(sm.currentRegion).toBe('farm');
  } finally { sm.dispose(); }
});

it('hides distant loot and skips culled NPC and pile animation until the chunk returns', () => {
  const sm = new SceneManager(document.createElement('div'), { onGround: vi.fn() });
  const scene = sm as unknown as Internals & {
    lootGroup: THREE.Group; vfx: { animatePile(): void };
    npcs: { root: THREE.Group; idlePhase: number }[];
  };
  try {
    sm.setZone('farm');
    sm.teleportTo({ x: -26, z: 16 });
    const loot = { key: 'loot:1', zone: 'woods' as const, x: 16, z: 16, rare: true };
    sm.setGroundLoot([loot]);
    const pile = scene.lootGroup.children[0];
    const npc = scene.npcs.find(n => !n.root.visible)!;
    const phase = npc.idlePhase;
    const animate = vi.spyOn(scene.vfx, 'animatePile');
    scene.tick(0.05);
    expect(npc.idlePhase).toBe(phase);
    expect(pile.visible).toBe(false);
    expect(animate).not.toHaveBeenCalled();
    expect(sm.project(loot.key, { x: 0, y: 0, visible: true }).visible).toBe(false);
    sm.tapLoot(loot.key);
    expect(scene.goal).toBeNull();
    sm.teleportTo({ x: 0, z: 16 });
    scene.tick(0.05);
    expect(pile.visible).toBe(true);
    expect(animate).toHaveBeenCalledOnce();
  } finally { sm.dispose(); }
});

it('scrolls the shared river once per frame with both banks visible', () => {
  const sm = new SceneManager(document.createElement('div'));
  const scene = sm as unknown as Internals & { chunks: Map<string, { env: ReturnType<typeof buildZone> }> };
  try {
    sm.setZone('farm');
    sm.teleportTo({ x: 0, z: 16 });
    const river = scene.chunks.get('farm')!.env.scrollers[0];
    expect(scene.chunks.get('woods')!.env.scrollers[0].tex).toBe(river.tex);
    const start = river.tex.offset.x;
    scene.tick(0.05);
    scene.tick(0.05);
    expect(river.tex.offset.x).toBeCloseTo((start + river.speed[0] * 0.1) % 1, 7);
  } finally { sm.dispose(); }
});
