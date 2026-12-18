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

it('reports free-walk gate arrival once and places the player inside the destination', () => {
  const onGate = vi.fn();
  const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate });
  try {
    const scene = sm as unknown as Internals;
    sm.setZone('farm');
    scene.walkPlayer({ x: 12.6, z: 0 }, null);
    for (let i = 0; i < 120; i++) scene.tick(0.05);
    expect(onGate).toHaveBeenCalledWith('gate_farm_east');
    sm.setZone('woods', 'gate_woods_west');
    scene.tick(0.05);
    expect(scene.actors.get(PLAYER_KEY)?.pos).toMatchObject({ x: -10.4, z: 0 });
    expect(onGate).toHaveBeenCalledTimes(1);
  } finally {
    sm.dispose();
  }
});

// ---------------------------------------------------------------- v3 Phase 2B: spells, gates, NPCs, hero

import { SpellVfxSystem, MAX_SPELL_EFFECTS } from '../src/world/spellVfx.ts';
import { GATE_SPAWN_COOLDOWN } from '../src/world/SceneManager.ts';
import { animateRig, buildAdventurer, showTool, type Rig } from '../src/world/characters.ts';
import { buildNpcRig } from '../src/world/npcs.ts';
import { SPELLS } from '../src/engine/magic.ts';
import { TIER_INFO } from '../src/engine/items.ts';
import { getZoneGates, getZoneNpcs } from '../src/world/navigation.ts';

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
    sm.setZone('peak');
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

  it('tap-to-travel walks the hero into the gate and reports it once', () => {
    const onGate = vi.fn();
    const onGround = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onGround });
    const int = sm as unknown as V3Internals;
    sm.setZone('woods');
    sm.tapGate('gate_woods_east');
    expect(onGround).toHaveBeenCalledTimes(1); // drops the current activity
    expect(int.goal?.key).toBe('gate:gate_woods_east');
    for (let i = 0; i < 160; i++) int.tick(0.05);
    expect(onGate).toHaveBeenCalledTimes(1);
    expect(onGate).toHaveBeenCalledWith('gate_woods_east');
    sm.dispose();
  });

  it('spawns at the matching entrance facing inward and never bounces straight back', () => {
    const onGate = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate });
    const int = sm as unknown as V3Internals;
    sm.setZone('crypt', 'gate_crypt_east');
    const p = (sm as unknown as { actors: Map<string, { facing: number; pos: THREE.Vector3 }> }).actors.get(PLAYER_KEY)!;
    expect(p.pos).toMatchObject({ x: 10.4, z: 0 });
    expect(p.facing).toBeCloseTo(-Math.PI / 2); // facing west, into the zone
    for (let i = 0; i < Math.ceil((GATE_SPAWN_COOLDOWN + 1) / 0.05); i++) int.tick(0.05);
    expect(onGate).not.toHaveBeenCalled();
    // walking straight back out afterwards does travel
    int.walkPlayer({ x: 12.6, z: 0 }, null);
    for (let i = 0; i < 40; i++) int.tick(0.05);
    expect(onGate).toHaveBeenCalledWith('gate_crypt_east');
    sm.dispose();
  });

  it('a raycast tap on the archway picks the gate', () => {
    const onGate = vi.fn();
    const sm = new SceneManager(document.createElement('div'), { walkToTarget: true, onGate, onGround: () => undefined });
    const int = sm as unknown as V3Internals & { raycaster: THREE.Raycaster; pick(x: number, y: number): void; camera: THREE.Camera };
    sm.setZone('farm');
    int.tick(0.05);
    const gate = getZoneGates('farm')[0];
    // aim the ray straight at the lintel
    vi.spyOn(int.raycaster, 'setFromCamera').mockImplementation(function (this: THREE.Raycaster) {
      this.camera = int.camera;
      this.ray.origin.set(gate.pos.x - 6, 3.05, gate.pos.z);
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
    expect(sm.npcKeys).toEqual(getZoneNpcs('farm').map((n) => `npc:${n.npcId}`));
    expect(countShadowCasters(int.npcGroup)).toBe(0);
    expect(meshes(int.npcGroup).length).toBeGreaterThan(100);
    sm.setZone('woods');
    expect(sm.npcKeys).toEqual(['npc:lyra']);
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

  it('full Rune armour is bright, glowing Rune cyan; Adamant is dark forest green', () => {
    const rune = colorsOf(buildAdventurer({ helm: 'rune', body: 'rune', legs: 'rune', shield: 'rune', weapon: 'rune' }));
    const runePlates = rune.filter((c) => c.hex === TIER_INFO.rune.color);
    expect(runePlates.length).toBeGreaterThan(15);
    expect(runePlates.every((c) => c.metal >= 0.7 && c.glow >= 0.3)).toBe(true);
    const addy = colorsOf(buildAdventurer({ helm: 'adamant', body: 'adamant', legs: 'adamant', shield: 'adamant' }));
    const addyPlates = addy.filter((c) => c.hex === TIER_INFO.adamant.color);
    expect(addyPlates.length).toBeGreaterThan(15);
    expect(addyPlates.every((c) => c.glow > 0 && c.glow < 0.3)).toBe(true);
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
