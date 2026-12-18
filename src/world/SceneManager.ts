/**
 * Three.js scene for the classic angled-camera world view.
 * Owns the renderer (ACES tone mapping, soft shadows), camera, zone environment, characters,
 * resource nodes, tap-to-walk pathing and animations. React talks to it through a small
 * imperative API (see WorldViewport3D). Path planning itself is pure (navigation.ts).
 */
import * as THREE from 'three';
import { getMonster } from '../engine/monsters.ts';
import type { TierId } from '../engine/items.ts';
import { basic, disposeCaches } from './builders.ts';
import { animateRig, buildAdventurer, buildMonster, showTool, type GearTints, type Rig, type ToolKind } from './characters.ts';
import type { SpellId } from '../engine/magic.ts';
import { buildNpc, isNpcKey, type NpcVisual } from './npcs.ts';
import { SpellVfxSystem } from './spellVfx.ts';
import type { CombatRelation } from '../engine/combat.ts';
import {
  getZoneGates, getZoneNpcs, getZoneStations, isStationKey, npcTalkPoint, type NpcId, type StationKind, type SmithyStation, type ZoneGate, type ZoneNpc,
  findTriggeredGate, getGateSpawnPoint, ALLY_SLOTS, BOSS_SLOT, MONSTER_SLOTS, PLAYER_HOME, clampToWalkable, findPath, navFor, resourcesFor, surfaceY, type NavMap, type Vec2,
  clampToWorldWalkable, findWorldPath, isWorldWalkable, worldNpcs, worldResourceStand, worldSlot, worldSurfaceY,
} from './navigation.ts';
import type { ZoneId } from '../engine/monsters.ts';
import {
  CHUNK_ORIGIN, LODESTONES, OVERWORLD_ZONES, biomeWeightsAt, chunkDistance, isOverworldZone, localToWorld, regionAt, type BiomeWeights,
} from './overworld.ts';
import { paintSkyDome, skyDome, type NodeVisual, type StationVisual } from './props.ts';
import { disposeTextures, glowTexture } from './textures.ts';
import { animateSeams, animateZone, buildOverworldSeams, buildZone, type GateVisual, type OverworldSeams, type SceneZone, type ZoneEnv } from './zones.ts';

import { currentRenderPreset, isDrag, PLAYER_KEY, PLAYER_WALK_SPEED } from './constants.ts';
export { PLAYER_KEY, webglAvailable } from './constants.ts';

export interface SceneEntity {
  key: string;
  kind: 'monster' | 'ally';
  monsterId?: string;
  name: string;
  tier?: TierId;
  role?: 'fighter' | 'tank' | 'healer';
  dead?: boolean;
}

/** A ground loot pile to show (auto-loot off): tap to walk over and pick it up. */
export interface SceneLoot {
  zone?: ZoneId;
  key: string;
  x: number;
  z: number;
  rare: boolean;
}

/** Live positions for the corner minimap (sampled ~12 Hz by `Minimap`). */
export interface MinimapState {
  /** v5: positions are overworld (world) coordinates and the map shows the whole continent. */
  overworld?: boolean;
  player: { x: number; z: number; facing: number } | null;
  monsters: { x: number; z: number }[];
  loot: { x: number; z: number; rare: boolean }[];
}

/** What the player is doing at a world resource. */
export interface SceneActivity {
  spot: string;
  action: 'chop' | 'mine' | 'fish';
}

interface Actor {
  key: string;
  rig: Rig;
  scale: number;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  /** Remaining waypoints (player) or a single destination (others). */
  path: Vec2[];
  facing: number;
  attackT: number;
  hurtT: number;
  deadT: number; // <0 alive; >=0 seconds since death
  walkPhase: number;
  idlePhase: number;
  lookAt: string | null;
  sig: string;
  /** <0 none; else seconds into a staff-raise spell cast. */
  castT: number;
}

/** Seconds a staff-raise cast animation lasts. */
const CAST_DURATION = 0.55;
/** After spawning at a gate, the hero can't trigger a gate for this long (never bounces back). */
export const GATE_SPAWN_COOLDOWN = 1.2;
const gateKey = (id: string) => `gate:${id}`;
const isGateKey = (key: string) => key.startsWith('gate:');
const isLootKey = (key: string) => key.startsWith('loot:');
/** Bow draw time before the arrow leaves the string (matches the rig's draw → release at 56% of the swing). */
const ARROW_RELEASE_DELAY = 0.42 * 0.56;
/** Goals the hero keeps walking to even when the combat target changes. */
const isStickyGoal = (key: string) => key.startsWith('res:') || isNpcKey(key) || isGateKey(key) || isLootKey(key) || isStationKey(key);

const TOOL_FOR: Record<SceneActivity['action'], ToolKind> = { chop: 'axe', mine: 'pickaxe', fish: 'rod' };
const WALK_SPEED = PLAYER_WALK_SPEED;
/** Walking within this distance of a ground loot pile picks it up. */
export const LOOT_PICKUP_RADIUS = 0.8;
const SHADOW_HALF = 12;

/** v5 chunk streaming: a chunk shows when the hero is within this distance of its rectangle… */
export const CHUNK_VIEW_DISTANCE = 20;
/** …and hides again beyond this one (hysteresis: no flicker when walking along a threshold). */
export const CHUNK_HIDE_DISTANCE = 23;
/** Only shadow casters this close to the hero cast (the shadow frustum is ±12 around it anyway). */
export const SHADOW_CASTER_RADIUS = 18;
/** Hard cap on simultaneously active shadow casters (v4's per-zone mobile budget was ≤ 80). */
export const MAX_ACTIVE_SHADOW_CASTERS = 100;
/** The hero must be this far inside a neighbouring region before it counts as entered. */
const REGION_HYSTERESIS = 0.30;
/** Seconds between chunk visibility / shadow-caster re-evaluations. */
const CULL_INTERVAL = 0.2;

/** One biome chunk of the unified overworld scene. */
interface WorldChunk {
  zone: ZoneId;
  env: ZoneEnv;
  origin: Vec2;
  visible: boolean;
  /** Meshes flagged as casters at build time, with their fixed world positions. */
  casters: { mesh: THREE.Mesh; x: number; z: number }[];
}

/** Pre-parsed lighting / sky / fog of a biome (for per-frame blending). */
interface BiomeLook {
  zen: THREE.Color;
  hor: THREE.Color;
  gnd: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiI: number;
  sun: THREE.Color;
  sunI: number;
}

interface Placed<T> {
  v: T;
  /** Owning env's world offset. */
  ox: number;
  oz: number;
  zone: SceneZone;
}

export interface SceneOptions {
  /** The hero walked into (or tapped and reached) a zone gate. */
  onGate?: (id: string) => void;
  /** The hero walked up to a tapped NPC. */
  onNpc?: (id: NpcId) => void;
  /** Tapped a monster. */
  onPick?: (key: string) => void;
  /** Tapped a tree / ore rock / fishing spot. */
  onResource?: (key: string) => void;
  /** Tapped walkable ground (free tap-to-walk). */
  onGround?: (x: number, z: number) => void;
  /** The player finished walking up to a monster, resource spot or ground loot pile. */
  onArrive?: (key: string) => void;
  /** The hero walked up to a tapped smithing station (furnace / anvil). */
  onStation?: (kind: StationKind) => void;
  /**
   * The hero walked onto a ground loot pile (tapped or just walking over it). Fired once per entry
   * into the pile's pickup radius. Falls back to `onArrive('loot:…')` when not set.
   */
  onLootPickup?: (key: string) => void;
  /** Player walks over to its target (solo combat). In PQ, party holds formation. */
  walkToTarget?: boolean;
  /**
   * v5 overworld: the hero walked (or teleported) across a region border. Fired once per crossing;
   * the scene itself never reloads — chunks, ground loot and the walk carry on.
   */
  onRegionChange?: (zone: ZoneId) => void;
}

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 220);
  private container: HTMLElement;
  private opts: SceneOptions;
  private zone: SceneZone | null = null;
  private nav: NavMap = navFor('farm');
  private env: ZoneEnv | null = null;
  private hemi = new THREE.HemisphereLight('#fff', '#444', 1.5);
  private sun = new THREE.DirectionalLight('#fff', 2);
  private actors = new Map<string, Actor>();
  private actorGroup = new THREE.Group();
  private ring!: THREE.Mesh;
  private clickRing!: THREE.Mesh;
  private clickDot!: THREE.Sprite;
  private clickT = -1;
  private targetKey: string | null = null;
  private activity: SceneActivity | null = null;
  /** Where the player is heading and what to report on arrival. */
  private goal: { key: string | null; x: number; z: number } | null = null;
  private actionActive = false;
  private actionT = 0;
  private raf = 0;
  private timer = new THREE.Timer();
  private elapsed = 0;
  private running = false;
  private yaw = 0;
  private yawTarget = 0;
  private focus = new THREE.Vector3(PLAYER_HOME.x, 0, PLAYER_HOME.z - 1);
  private ro: ResizeObserver | null = null;
  private width = 1;
  private height = 1;
  private frameListeners = new Set<() => void>();
  private pointer = { down: false, id: -1, x: 0, y: 0, startX: 0, startY: 0, dragged: false };
  private raycaster = new THREE.Raycaster();
  private gear: GearTints = {};
  private tmpV = new THREE.Vector3();
  private vfx: SpellVfxSystem | null = null;
  private npcs: NpcVisual[] = [];
  private npcGroup = new THREE.Group();
  private lootGroup = new THREE.Group();
  private lootPiles = new Map<string, { zone: ZoneId; root: THREE.Group; x: number; z: number; rare: boolean }>();
  private blobGeo: THREE.BufferGeometry | null = null;
  private blobMat: THREE.Material | null = null;
  /** Seconds left before a gate can trigger (spawn cooldown). */
  private gateCooldown = 0;
  /** Loot piles the hero is standing in (pickup already attempted for this visit — no toast spam). */
  private lootInside = new Set<string>();
  /** A gate already fired in this zone (waiting for the zone switch). */
  private gateFired = false;

  // ---- v5 unified overworld
  /** 'overworld' = the four biome chunks in one scene; 'instance' = a standalone zone (PQ vault). */
  private mode: 'overworld' | 'instance' | null = null;
  private chunks = new Map<ZoneId, WorldChunk>();
  private worldRoot = new THREE.Group();
  private seams: OverworldSeams | null = null;
  private sky: { mesh: THREE.Mesh; geo: THREE.BufferGeometry; mat: THREE.Material } | null = null;
  private looks = new Map<ZoneId, BiomeLook>();
  private fogExp = new THREE.FogExp2('#cfe6f2', 0.014);
  /** Region the hero is standing in (drives onRegionChange). */
  private region: ZoneId | null = null;
  /** Hero position saved when entering an instance (restored on the way out). */
  private savedOverworldPos: Vec2 | null = null;
  private cullT = 0;
  private lastCullPos = { x: Infinity, z: Infinity };
  private painted: BiomeWeights | null = null;
  private baseHemiI = 1.5;
  private nodeMap = new Map<string, Placed<NodeVisual>>();
  private gateMap = new Map<string, Placed<GateVisual>>();
  private stationMap = new Map<string, Placed<StationVisual> & { def: SmithyStation }>();
  /** Zone of each NPC visual (Kael has two). */
  private npcZone = new Map<NpcVisual, SceneZone>();

  private inputBound = false;

  /**
   * Exception-safe: if anything fails after the WebGL renderer exists (e.g. a CanvasTexture can't get a
   * 2D context), everything created so far is disposed and the canvas removed before rethrowing, so the
   * 2D fallback never leaks an orphaned WebGL context or DOM canvas.
   */
  constructor(container: HTMLElement, opts: SceneOptions = {}) {
    this.container = container;
    this.opts = opts;
    const preset = currentRenderPreset();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    try {
      this.init(container, preset.pixelRatio, preset.shadowMapSize);
    } catch (e) {
      this.teardown();
      throw e;
    }
  }

  private init(container: HTMLElement, pixelRatio: number, shadowMapSize: number) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    // Soft PCF filtering. three r18x folded PCFSoftShadowMap into PCFShadowMap (soft, radius-aware);
    // requesting the old constant only logs a deprecation warning, so ask for the soft PCF path directly.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    // Soft sun with a tight, player-following shadow frustum (crisp + cheap on iPhone).
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    const sc = this.sun.shadow.camera;
    sc.left = -SHADOW_HALF;
    sc.right = SHADOW_HALF;
    sc.top = SHADOW_HALF;
    sc.bottom = -SHADOW_HALF;
    sc.near = 1;
    sc.far = 60;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 3;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.actorGroup, this.npcGroup, this.lootGroup);
    this.vfx = new SpellVfxSystem(this.scene);
    this.blobGeo = new THREE.CircleGeometry(0.42, 20).rotateX(-Math.PI / 2);
    this.blobMat = new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.28, depthWrite: false });

    const ringGeo = new THREE.RingGeometry(0.75, 0.95, 32).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(ringGeo, basic('#ffd34a', 0.9));
    this.ring.visible = false;
    this.ring.renderOrder = 2;
    this.scene.add(this.ring);

    // Classic yellow ground click-ring.
    const clickGeo = new THREE.RingGeometry(0.28, 0.4, 32).rotateX(-Math.PI / 2);
    this.clickRing = new THREE.Mesh(clickGeo, new THREE.MeshBasicMaterial({ color: '#ffd23a', transparent: true, opacity: 0, depthWrite: false }));
    this.clickRing.visible = false;
    this.clickRing.renderOrder = 3;
    this.clickDot = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glowTexture(), color: '#ffe070', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.clickDot.visible = false;
    this.scene.add(this.clickRing, this.clickDot);

    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.bindInput();
    document.addEventListener('visibilitychange', this.onVisibility);
    this.ensurePlayer();
    this.start();
  }

  // -------------------------------------------------------------- public API

  /**
   * Show a zone. Overworld biomes all live in one continuous scene: switching to one that the hero is
   * already standing in changes nothing (that's just walking across a border); otherwise the hero is
   * placed at the matching gate entrance / its lodestone. `at` (a remembered world position) is used
   * when the overworld is (re)entered — e.g. after remounting the viewport. The PQ vault is an instance:
   * entering it saves the hero's overworld position and leaving restores it exactly.
   */
  setZone(zone: SceneZone, entrance?: string | null, at?: Vec2 | null) {
    if (isOverworldZone(zone)) {
      this.enterOverworld(zone, entrance ?? null, at ?? null);
      return;
    }
    if (zone === this.zone && this.mode === 'instance') return;
    const player = this.actors.get(PLAYER_KEY);
    if (this.mode === 'overworld' && player) this.savedOverworldPos = { x: player.pos.x, z: player.pos.z };
    this.mode = 'instance';
    this.zone = zone;
    this.worldRoot.visible = false;
    if (this.sky) this.sky.mesh.visible = false;
    const spawn = (entrance && getGateSpawnPoint(zone, entrance)) || PLAYER_HOME;
    this.nav = navFor(zone);
    if (this.env) this.disposeEnv(this.env);
    this.env = buildZone(zone);
    this.scene.add(this.env.group);
    this.indexEnv(this.env, zone, 0, 0);
    this.scene.background = new THREE.Color(this.env.sky.horizon);
    this.scene.fog = new THREE.FogExp2(this.env.fog.color, this.env.fog.density);
    this.hemi.color.set(this.env.hemi[0]);
    this.hemi.groundColor.set(this.env.hemi[1]);
    this.baseHemiI = this.env.hemi[2];
    this.hemi.intensity = this.baseHemiI;
    this.sun.color.set(this.env.sun[0]);
    this.sun.intensity = this.env.sun[1];
    this.vfx?.clear();
    this.clearLoot();
    this.buildNpcs(zone);
    this.gateFired = false;
    this.gateCooldown = entrance ? GATE_SPAWN_COOLDOWN : 0.4;
    const gate = entrance ? getZoneGates(zone).find((g) => g.id === entrance) : undefined;
    if (player) {
      player.pos.set(spawn.x, 0, spawn.z);
      player.path = [];
      // Face inward, away from the gate we came through.
      if (gate) player.facing = gate.side === 'east' ? -Math.PI / 2 : Math.PI / 2;
    }
    this.goal = null;
    this.actionActive = false;
    this.focus.set(spawn.x, 0, spawn.z - 1);
    this.applyActivity(true);
  }

  private enterOverworld(zone: ZoneId, entrance: string | null, at: Vec2 | null) {
    const entering = this.mode !== 'overworld';
    if (entering) {
      if (this.env) {
        this.disposeEnv(this.env);
        this.env = null;
      }
      this.vfx?.clear();
      this.clearLoot();
      this.ensureOverworld();
      this.mode = 'overworld';
      this.worldRoot.visible = true;
      if (this.sky) this.sky.mesh.visible = true;
      this.scene.fog = this.fogExp;
      this.buildNpcs(zone);
    }
    this.zone = zone;
    this.nav = navFor(zone);
    let spawn: Vec2 | null = null;
    let facing: number | null = null;
    const saved = this.savedOverworldPos;
    this.savedOverworldPos = null;
    if (entering && saved && isWorldWalkable(saved) && chunkDistance(zone, saved) <= REGION_HYSTERESIS) spawn = saved;
    else if (entering && at && isWorldWalkable(at) && chunkDistance(zone, at) <= REGION_HYSTERESIS) spawn = { x: at.x, z: at.z };
    else if (!entering && this.region === zone) spawn = null; // walked across the border: nothing to do
    else {
      const gate = entrance ? getZoneGates(zone).find((g) => g.id === entrance) : undefined;
      const gs = gate ? getGateSpawnPoint(zone, gate.id) : undefined;
      if (gate && gs) {
        spawn = localToWorld(zone, gs);
        facing = gate.side === 'east' ? -Math.PI / 2 : gate.side === 'west' ? Math.PI / 2 : gate.side === 'north' ? 0 : Math.PI;
      } else spawn = { ...LODESTONES[zone] };
    }
    if (spawn) {
      this.placePlayer(spawn, facing);
      this.region = zone;
      this.applyActivity(true);
    } else if (entering) this.applyActivity(true);
    this.updateChunks(true);
    this.blendBiomes(true);
  }

  /** Puts the hero at a world point (no walk), snapping the camera, and tracks its region. */
  private placePlayer(spawn: Vec2, facing: number | null = null) {
    const player = this.actors.get(PLAYER_KEY);
    if (player) {
      player.pos.set(spawn.x, this.surfaceAt(spawn), spawn.z);
      player.path = [];
      if (facing !== null) player.facing = facing;
    }
    this.goal = null;
    this.actionActive = false;
    this.focus.set(spawn.x, 0, spawn.z - 1.2);
    if (this.mode === 'overworld') this.region = regionAt(spawn);
  }

  /**
   * Fast travel / Home Teleport: the hero vanishes in a ring of blue light and reappears at `to`
   * (clamped to walkable ground). Reports the new region if it changed.
   */
  teleportTo(to: Vec2) {
    const p = this.actors.get(PLAYER_KEY);
    if (!p) return;
    const dest = this.mode === 'overworld' ? clampToWorldWalkable(to) : clampToWalkable(this.nav, to);
    this.vfx?.playTeleport(new THREE.Vector3(p.pos.x, p.pos.y, p.pos.z));
    const before = this.region;
    this.placePlayer(dest);
    this.syncTool();
    this.vfx?.playTeleport(new THREE.Vector3(dest.x, this.surfaceAt(dest), dest.z));
    if (this.mode === 'overworld') {
      this.lootInside.clear();
      for (const [key, l] of this.lootPiles) if (this.playerNearLoot(l)) this.lootInside.add(key);
      this.updateChunks(true);
      this.blendBiomes(true);
      if (this.region && this.region !== before) this.opts.onRegionChange?.(this.region);
    }
  }

  /** Teleport ring VFX at a world ground point (no movement). */
  playTeleportEffect(pos: Vec2) {
    this.vfx?.playTeleportEffect(new THREE.Vector3(pos.x, this.surfaceAt(pos), pos.z));
  }

  /** Running teleport rings (tests). */
  get teleportEffects() {
    return this.vfx?.teleportCount ?? 0;
  }

  /** Builds the four biome chunks, the seams and the shared sky once (kept while in an instance). */
  private ensureOverworld() {
    if (this.chunks.size) return;
    this.scene.add(this.worldRoot);
    for (const zone of OVERWORLD_ZONES) {
      const env = buildZone(zone, { overworld: true });
      const origin = CHUNK_ORIGIN[zone];
      env.group.position.set(origin.x, 0, origin.z);
      env.group.userData.chunk = zone;
      this.worldRoot.add(env.group);
      env.group.updateMatrixWorld(true);
      const casters: WorldChunk['casters'] = [];
      const v = new THREE.Vector3();
      env.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.castShadow) {
          m.getWorldPosition(v);
          casters.push({ mesh: m, x: v.x, z: v.z });
        }
      });
      this.chunks.set(zone, { zone, env, origin, visible: true, casters });
      this.indexEnv(env, zone, origin.x, origin.z);
      this.looks.set(zone, {
        zen: new THREE.Color(env.sky.zenith), hor: new THREE.Color(env.sky.horizon), gnd: new THREE.Color(env.sky.ground),
        fog: new THREE.Color(env.fog.color), fogDensity: env.fog.density,
        hemiSky: new THREE.Color(env.hemi[0]), hemiGround: new THREE.Color(env.hemi[1]), hemiI: env.hemi[2],
        sun: new THREE.Color(env.sun[0]), sunI: env.sun[1],
      });
    }
    this.seams = buildOverworldSeams();
    this.worldRoot.add(this.seams.group);
    const farm = this.chunks.get('farm')!.env.sky;
    this.sky = skyDome(farm);
    this.scene.add(this.sky.mesh);
  }

  /** Lookup tables for an env's tappable / animated parts (world offset `ox`, `oz`). */
  private indexEnv(env: ZoneEnv, zone: SceneZone, ox: number, oz: number) {
    for (const n of env.nodes) this.nodeMap.set(n.key, { v: n, ox, oz, zone });
    for (const g of env.gates) this.gateMap.set(g.id, { v: g, ox, oz, zone });
    for (const st of env.stations) {
      const def = getZoneStations(zone).find((x) => x.key === st.key);
      if (def) this.stationMap.set(st.key, { v: st, ox, oz, zone, def });
    }
  }

  private unindexEnv(env: ZoneEnv) {
    for (const n of env.nodes) if (this.nodeMap.get(n.key)?.v === n) this.nodeMap.delete(n.key);
    for (const g of env.gates) if (this.gateMap.get(g.id)?.v === g) this.gateMap.delete(g.id);
    for (const st of env.stations) if (this.stationMap.get(st.key)?.v === st) this.stationMap.delete(st.key);
  }

  /** Whether a placed part's chunk is currently shown (always true in an instance). */
  private shown(zone: SceneZone) {
    if (this.mode !== 'overworld') return true;
    return isOverworldZone(zone) ? this.chunks.get(zone)?.visible ?? false : false;
  }

  private nodeRef(key: string) {
    const r = this.nodeMap.get(key);
    return r ? { n: r.v, x: r.v.root.position.x + r.ox, z: r.v.root.position.z + r.oz } : undefined;
  }

  private surfaceAt(p: Vec2) {
    return this.mode === 'overworld' ? worldSurfaceY(p) : surfaceY(this.nav, p);
  }

  /**
   * Chunk streaming: keep the hero's chunk and nearby ones visible, hide (and pause) far ones, and
   * let only the shadow casters near the hero cast (nearest MAX_ACTIVE_SHADOW_CASTERS at most).
   */
  private updateChunks(force = false) {
    if (this.mode !== 'overworld') return;
    const p = this.actors.get(PLAYER_KEY);
    if (!p) return;
    const pos = { x: p.pos.x, z: p.pos.z };
    if (!force && Math.hypot(pos.x - this.lastCullPos.x, pos.z - this.lastCullPos.z) < 0.25) return;
    this.lastCullPos = pos;
    const here = regionAt(pos);
    for (const c of this.chunks.values()) {
      const d = chunkDistance(c.zone, pos);
      const show = c.zone === here || d <= (c.visible ? CHUNK_HIDE_DISTANCE : CHUNK_VIEW_DISTANCE);
      c.visible = show;
      c.env.group.visible = show;
    }
    for (const n of this.npcs) n.root.visible = this.shown(this.npcZone.get(n) ?? 'farm');
    for (const l of this.lootPiles.values()) l.root.visible = this.shown(l.zone);
    const near: { mesh: THREE.Mesh; d: number }[] = [];
    for (const c of this.chunks.values()) {
      for (const cs of c.casters) {
        const d = Math.hypot(cs.x - pos.x, cs.z - pos.z);
        if (c.visible && d <= SHADOW_CASTER_RADIUS) near.push({ mesh: cs.mesh, d });
        else cs.mesh.castShadow = false;
      }
    }
    near.sort((a, b) => a.d - b.d);
    // Reserve one torso per actor, including temporarily hidden actors awaiting revival.
    const sceneryBudget = MAX_ACTIVE_SHADOW_CASTERS - this.actors.size;
    near.forEach((c, i) => (c.mesh.castShadow = i < sceneryBudget));
  }

  /**
   * Smoothly blends sky dome, sun, hemisphere light and fog between biomes by the hero's position
   * (`biomeWeightsAt`) — crossing a border fades Oakvale's blue sky into Goblin Woods' dusk, etc.
   */
  private blendBiomes(force = false) {
    if (this.mode !== 'overworld' || !this.looks.size) return;
    const p = this.actors.get(PLAYER_KEY);
    const w = biomeWeightsAt(p ? { x: p.pos.x, z: p.pos.z } : { x: 0, z: 0 });
    const mix = (pick: (l: BiomeLook) => THREE.Color, out: THREE.Color) => {
      out.setRGB(0, 0, 0);
      for (const z of OVERWORLD_ZONES) {
        const c = pick(this.looks.get(z)!);
        out.r += c.r * w[z];
        out.g += c.g * w[z];
        out.b += c.b * w[z];
      }
      return out;
    };
    const num = (pick: (l: BiomeLook) => number) => OVERWORLD_ZONES.reduce((s, z) => s + pick(this.looks.get(z)!) * w[z], 0);
    mix((l) => l.fog, this.fogExp.color);
    this.fogExp.density = num((l) => l.fogDensity);
    if (!(this.scene.background instanceof THREE.Color)) this.scene.background = new THREE.Color();
    mix((l) => l.hor, this.scene.background as THREE.Color);
    mix((l) => l.hemiSky, this.hemi.color);
    mix((l) => l.hemiGround, this.hemi.groundColor);
    this.baseHemiI = num((l) => l.hemiI);
    mix((l) => l.sun, this.sun.color);
    this.sun.intensity = num((l) => l.sunI);
    const prev = this.painted;
    if (this.sky && (force || !prev || OVERWORLD_ZONES.some((z) => Math.abs(prev[z] - w[z]) > 0.004))) {
      this.painted = w;
      paintSkyDome(this.sky.geo, mix((l) => l.zen, new THREE.Color()), mix((l) => l.hor, new THREE.Color()), mix((l) => l.gnd, new THREE.Color()));
    }
  }

  /** Current biome weights at the hero (tests / debug). */
  get biomeWeights(): BiomeWeights | null {
    const p = this.actors.get(PLAYER_KEY);
    return this.mode === 'overworld' && p ? biomeWeightsAt({ x: p.pos.x, z: p.pos.z }) : null;
  }

  /** Region the hero is in (overworld) — null inside an instance. */
  get currentRegion(): ZoneId | null {
    return this.mode === 'overworld' ? this.region : null;
  }

  /** Visible biome chunks (tests). */
  get visibleChunks(): ZoneId[] {
    return [...this.chunks.values()].filter((c) => c.visible && this.mode === 'overworld').map((c) => c.zone);
  }

  /** Meshes that will actually cast shadows this frame (visible all the way up and flagged). */
  get activeShadowCasters(): number {
    let n = 0;
    this.scene.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh && o.castShadow) n++;
    });
    return n;
  }

  /** The hero's world position (the game remembers it across remounts). */
  get playerPosition(): Vec2 | null {
    const p = this.actors.get(PLAYER_KEY);
    return p ? { x: p.pos.x, z: p.pos.z } : null;
  }

  /** 'overworld' | 'instance' (tests). */
  get sceneMode() {
    return this.mode;
  }

  /** Region tracking: fires onRegionChange once the hero is clearly inside a new biome. */
  private trackRegion() {
    if (this.mode !== 'overworld') return;
    const p = this.actors.get(PLAYER_KEY);
    if (!p) return;
    const pos = { x: p.pos.x, z: p.pos.z };
    const r = regionAt(pos);
    if (r === this.region) return;
    if (this.region && chunkDistance(this.region, pos) <= REGION_HYSTERESIS) return;
    this.region = r;
    this.opts.onRegionChange?.(r);
  }

  setPlayerGear(gear: GearTints) {
    const sig = JSON.stringify(gear);
    if (sig === JSON.stringify(this.gear)) return;
    this.gear = gear;
    const p = this.actors.get(PLAYER_KEY);
    if (p) {
      this.replaceRig(p, buildAdventurer(gear), sig);
      this.syncTool();
    }
  }

  setEntities(list: SceneEntity[]) {
    const previousSize = this.actors.size;
    const keep = new Set([PLAYER_KEY]);
    let mi = 0;
    let ai = 0;
    for (const e of list) {
      keep.add(e.key);
      const isBoss = e.kind === 'monster' && !!e.monsterId && !!getMonster(e.monsterId).boss;
      const slot = isBoss ? BOSS_SLOT : e.kind === 'monster' ? MONSTER_SLOTS[mi++ % MONSTER_SLOTS.length] : ALLY_SLOTS[ai++ % ALLY_SLOTS.length];
      const sig = `${e.kind}|${e.monsterId ?? ''}|${e.tier ?? ''}|${e.role ?? ''}`;
      let a = this.actors.get(e.key);
      if (!a) {
        const at = this.mode === 'overworld' && this.zone ? worldSlot(this.zone, slot) : { x: slot[0], z: slot[1] };
        a = this.createActor(e.key, this.buildRig(e), [at.x, at.z], e);
        a.sig = sig;
      } else if (a.sig !== sig) {
        this.replaceRig(a, this.buildRig(e), sig);
      }
      const home = this.mode === 'overworld' && this.zone ? worldSlot(this.zone, slot) : { x: slot[0], z: slot[1] };
      a.home.set(home.x, 0, home.z);
      if (a.deadT < 0) a.path = [{ x: a.home.x, z: a.home.z }];
      if (e.dead && a.deadT < 0) a.deadT = 0;
      if (!e.dead && a.deadT >= 0) this.revive(a);
    }
    for (const [key, a] of this.actors) {
      if (!keep.has(key)) {
        this.actorGroup.remove(a.rig.root);
        this.actors.delete(key);
      }
    }
    if (previousSize !== this.actors.size) this.updateChunks(true);
    this.updateFacing();
  }

  setTarget(key: string | null) {
    this.targetKey = key;
    this.updateFacing();
  }

  /** Skilling at a world node (null = not gathering). */
  setActivity(a: SceneActivity | null) {
    const same = a?.spot === this.activity?.spot && a?.action === this.activity?.action;
    this.activity = a;
    if (!same) this.applyActivity(false);
  }

  /** Attack swing (and a lunge) for the given actor. */
  playAttack(key: string) {
    const a = this.actors.get(key);
    // A staff cast already animates the hero's strike.
    if (a && a.deadT < 0 && a.castT < 0) a.attackT = 0;
  }

  playHurt(key: string) {
    const a = this.actors.get(key);
    if (a && a.deadT < 0) a.hurtT = 0;
  }

  playDeath(key: string) {
    const a = this.actors.get(key);
    if (a && a.deadT < 0) a.deadT = 0;
  }

  /**
   * Cast VFX: the hero raises the staff and `spellId` flies (or strikes) onto `targetKey`.
   * Missing target (e.g. it just died and vanished) → the spell flies straight ahead.
   */
  playSpell(spellId: SpellId, targetKey: string | null) {
    const p = this.actors.get(PLAYER_KEY);
    if (!p || !this.vfx) return;
    const t = targetKey ? this.actors.get(targetKey) : undefined;
    if (t) {
      const dx = t.pos.x - p.pos.x;
      const dz = t.pos.z - p.pos.z;
      if (Math.hypot(dx, dz) > 1e-3) p.facing = Math.atan2(dx, dz);
    }
    if (p.deadT < 0) {
      p.castT = 0;
      p.attackT = -1;
    }
    const fwdX = Math.sin(p.facing);
    const fwdZ = Math.cos(p.facing);
    const from = new THREE.Vector3(p.pos.x + fwdX * 0.45 + fwdZ * 0.2, p.pos.y + 1.75, p.pos.z + fwdZ * 0.45 - fwdX * 0.2);
    const to = t
      ? new THREE.Vector3(t.pos.x, t.pos.y + t.rig.height * t.scale * 0.5, t.pos.z)
      : new THREE.Vector3(p.pos.x + fwdX * 4, p.pos.y + 0.9, p.pos.z + fwdZ * 4);
    this.vfx.play(spellId, from, to, t ? t.pos.y : p.pos.y);
  }

  /** Running spell effects (tests). */
  get spellEffects() {
    return this.vfx?.activeCount ?? 0;
  }

  /**
   * Ranged shot: the hero (drawing its bow via playAttack) looses a fletched arrow at `targetKey`
   * once the draw completes. `relation` advantage → brighter gold trail.
   */
  playArrow(targetKey: string, opts: { hit?: boolean; relation?: CombatRelation } = {}) {
    const p = this.actors.get(PLAYER_KEY);
    const t = this.actors.get(targetKey);
    if (!p || !this.vfx) return;
    if (t) {
      const dx = t.pos.x - p.pos.x;
      const dz = t.pos.z - p.pos.z;
      if (Math.hypot(dx, dz) > 1e-3) p.facing = Math.atan2(dx, dz);
    }
    const fwdX = Math.sin(p.facing);
    const fwdZ = Math.cos(p.facing);
    const from = new THREE.Vector3(p.pos.x + fwdX * 0.55 + fwdZ * 0.12, p.pos.y + 1.38, p.pos.z + fwdZ * 0.55 - fwdX * 0.12);
    const to = t
      ? new THREE.Vector3(t.pos.x, t.pos.y + t.rig.height * t.scale * 0.55, t.pos.z)
      : new THREE.Vector3(p.pos.x + fwdX * 5, p.pos.y + 1.1, p.pos.z + fwdZ * 5);
    this.vfx.playArrow(from, to, { hit: opts.hit, hot: opts.relation === 'advantage', delay: ARROW_RELEASE_DELAY, ground: t ? t.pos.y : p.pos.y });
  }

  /** Celebratory rare-drop loot beam at an anchor (monster, ground pile, resource node or the hero). */
  playLootBeam(anchor: string) {
    if (!this.vfx) return;
    const at = this.anchorGround(anchor);
    if (at) this.vfx.playLootBeam(at);
  }

  /** Running arrows / loot beams (tests). */
  get arrowEffects() {
    return this.vfx?.arrowCount ?? 0;
  }
  get lootBeams() {
    return this.vfx?.beamCount ?? 0;
  }

  /** Show the current zone's ground loot piles (rebuilt by key; rare piles carry a pulsing beam). */
  setGroundLoot(list: SceneLoot[]) {
    if (!this.vfx) return;
    const keep = new Set<string>();
    for (const l of list) {
      keep.add(l.key);
      const cur = this.lootPiles.get(l.key);
      const zone = l.zone ?? regionAt(l);
      if (cur && cur.zone === zone && cur.rare === l.rare && cur.x === l.x && cur.z === l.z) continue;
      if (cur) this.lootGroup.remove(cur.root);
      if (!cur && this.playerNearLoot(l)) this.lootInside.add(l.key);
      const root = this.vfx.buildLootPile(l.rare);
      root.position.set(l.x, this.surfaceAt(l), l.z);
      root.traverse((o) => (o.userData.key = l.key));
      root.visible = this.shown(zone);
      this.lootGroup.add(root);
      this.lootPiles.set(l.key, { zone, root, x: l.x, z: l.z, rare: l.rare });
    }
    for (const [key, v] of this.lootPiles) {
      if (keep.has(key)) continue;
      this.lootGroup.remove(v.root);
      this.lootPiles.delete(key);
      this.lootInside.delete(key);
    }
  }

  /** Ground loot piles in the scene (tests). */
  get lootKeys() {
    return [...this.lootPiles.keys()];
  }

  /** Live snapshot for the corner minimap. */
  minimapState(): MinimapState {
    const p = this.actors.get(PLAYER_KEY);
    const monsters: MinimapState['monsters'] = [];
    for (const a of this.actors.values()) if (a.key !== PLAYER_KEY && a.deadT < 0 && this.isMonsterKey(a.key)) monsters.push({ x: a.pos.x, z: a.pos.z });
    return {
      overworld: this.mode === 'overworld',
      player: p ? { x: p.pos.x, z: p.pos.z, facing: p.facing } : null,
      monsters,
      loot: [...this.lootPiles.values()].map((l) => ({ x: l.x, z: l.z, rare: l.rare })),
    };
  }

  /** Camera yaw (radians) — the minimap rotates its "N" with it. */
  get cameraYaw() {
    return this.yaw;
  }

  /** A resource node reacts to a successful (or attempted) action. */
  pulseNode(key: string) {
    const n = this.nodeMap.get(key)?.v;
    if (n) n.pulse = 0;
  }

  revive(a: Actor | string) {
    const actor = typeof a === 'string' ? this.actors.get(a) : a;
    if (!actor) return;
    actor.deadT = -1;
    actor.rig.root.visible = true;
    actor.rig.root.rotation.x = 0;
    actor.rig.root.rotation.z = 0;
    actor.rig.body.position.y = 0;
  }

  resetCamera() {
    this.yawTarget = 0;
  }

  /** Screen position (CSS px within container) above an actor's head (or a resource node). */
  project(key: string, out: { x: number; y: number; visible: boolean }, heightFrac = 1.05) {
    const a = this.actors.get(key);
    const npc = !a && isNpcKey(key) ? this.nearestNpc(key) : undefined;
    const gate = !a && isGateKey(key) ? this.gateMap.get(key.slice(5)) : undefined;
    let hidden = false;
    if (a) {
      this.tmpV.set(a.pos.x, a.pos.y + a.rig.height * a.scale * heightFrac, a.pos.z);
    } else if (npc) {
      this.tmpV.set(npc.root.position.x, npc.rig.height * heightFrac, npc.root.position.z);
      hidden = !npc.root.visible;
    } else if (gate) {
      this.tmpV.set(gate.v.root.position.x + gate.ox, gate.v.labelY * Math.min(1, heightFrac), gate.v.root.position.z + gate.oz);
      hidden = !this.shown(gate.zone);
    } else if (!a && isStationKey(key)) {
      const st = this.stationMap.get(key);
      if (!st) {
        out.visible = false;
        return out;
      }
      this.tmpV.set(st.v.root.position.x + st.ox, st.v.height * Math.min(1.1, heightFrac), st.v.root.position.z + st.oz);
      hidden = !this.shown(st.zone);
    } else if (!a && isLootKey(key)) {
      const l = this.lootPiles.get(key);
      if (!l?.root.visible) {
        out.visible = false;
        return out;
      }
      this.tmpV.set(l.x, l.root.position.y + 0.8 * heightFrac, l.z);
    } else {
      const ref = this.nodeRef(key);
      if (!ref) {
        out.visible = false;
        return out;
      }
      this.tmpV.set(ref.x, ref.n.height * heightFrac, ref.z);
      hidden = !this.shown(this.nodeMap.get(key)!.zone);
    }
    this.tmpV.project(this.camera);
    out.x = ((this.tmpV.x + 1) / 2) * this.width;
    out.y = ((1 - this.tmpV.y) / 2) * this.height;
    out.visible = !hidden && this.tmpV.z < 1 && (!a || a.rig.root.visible);
    return out;
  }

  onFrame(fn: () => void) {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  dispose() {
    this.teardown();
  }

  /** Releases everything; tolerant of a partially constructed instance (see constructor). */
  private teardown() {
    this.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ro?.disconnect();
    this.ro = null;
    if (this.inputBound) this.unbindInput();
    if (this.env) this.disposeEnv(this.env);
    this.env = null;
    for (const c of this.chunks.values()) this.disposeEnv(c.env);
    this.chunks.clear();
    if (this.seams) {
      this.seams.group.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
      });
      this.seams.owned.forEach((g) => g.dispose());
      this.seams.ownedMats.forEach((m) => m.dispose());
      this.seams = null;
    }
    if (this.sky) {
      this.sky.geo.dispose();
      this.sky.mat.dispose();
      this.sky = null;
    }
    this.clearLoot();
    this.vfx?.dispose();
    this.vfx = null;
    this.clearNpcs();
    this.blobGeo?.dispose();
    this.blobMat?.dispose();
    // These may be undefined if construction failed half-way.
    this.ring?.geometry.dispose();
    this.clickRing?.geometry.dispose();
    (this.clickRing?.material as THREE.Material | undefined)?.dispose();
    this.clickDot?.material.dispose();
    this.sun.shadow.map?.dispose();
    this.scene.clear();
    this.actors.clear();
    disposeCaches();
    disposeTextures();
    const r = this.renderer;
    if (r) {
      r.dispose();
      r.forceContextLoss();
      r.domElement.remove();
    }
    this.frameListeners.clear();
  }

  // -------------------------------------------------------------- internals

  private clearLoot() {
    for (const v of this.lootPiles.values()) this.lootGroup.remove(v.root);
    this.lootPiles.clear();
    this.lootInside.clear();
  }

  private playerNearLoot(l: { x: number; z: number }) {
    const p = this.actors.get(PLAYER_KEY);
    return !!p && Math.hypot(p.pos.x - l.x, p.pos.z - l.z) <= LOOT_PICKUP_RADIUS;
  }

  private pickupLoot(key: string) {
    this.lootInside.add(key);
    if (this.opts.onLootPickup) this.opts.onLootPickup(key);
    else this.opts.onArrive?.(key);
  }

  /** Walk-over pickup: entering a pile's radius while moving picks it up once per visit. */
  private checkLootWalkOver(pos: { x: number; z: number }, moving: boolean) {
    for (const [key, l] of this.lootPiles) {
      const inside = Math.hypot(pos.x - l.x, pos.z - l.z) <= LOOT_PICKUP_RADIUS;
      if (!inside) this.lootInside.delete(key);
      else if (moving && !this.lootInside.has(key)) this.pickupLoot(key);
    }
  }

  /** Ground point under an anchor key (for loot beams). */
  private anchorGround(key: string): THREE.Vector3 | null {
    const a = this.actors.get(key);
    if (a) return new THREE.Vector3(a.pos.x, a.pos.y, a.pos.z);
    const l = this.lootPiles.get(key);
    if (l) return new THREE.Vector3(l.x, l.root.position.y, l.z);
    const n = this.nodeRef(key);
    if (n) return new THREE.Vector3(n.x, 0, n.z);
    return null;
  }

  private clearNpcs() {
    for (const n of this.npcs) this.npcGroup.remove(n.root);
    this.npcs = [];
    this.npcZone.clear();
  }

  /**
   * Sculpted NPCs (shared cached geometry; no shadow casters): every overworld NPC at its world
   * position, or just the instance zone's.
   */
  private buildNpcs(zone: SceneZone) {
    this.clearNpcs();
    if (!this.blobGeo || !this.blobMat) return;
    const list: { npc: ZoneNpc; zone: SceneZone }[] = this.mode === 'overworld'
      ? worldNpcs().map((n) => ({ npc: n, zone: n.zone }))
      : getZoneNpcs(zone).map((npc) => ({ npc, zone }));
    for (const { npc, zone: z } of list) {
      const v = buildNpc(npc, this.blobMat, this.blobGeo);
      this.npcGroup.add(v.root);
      this.npcs.push(v);
      this.npcZone.set(v, z);
    }
  }

  /** The NPC visual for a key nearest the hero (Kael stands in two places). */
  private nearestNpc(key: string): NpcVisual | undefined {
    const p = this.actors.get(PLAYER_KEY);
    let best: NpcVisual | undefined;
    let bestD = Infinity;
    for (const n of this.npcs) {
      if (n.key !== key) continue;
      const d = p ? Math.hypot(n.root.position.x - p.pos.x, n.root.position.z - p.pos.z) : 0;
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best;
  }

  /** NPCs this zone (tests / overlays). */
  get npcKeys() {
    return this.npcs.map((n) => n.key);
  }

  private disposeEnv(env: ZoneEnv) {
    this.unindexEnv(env);
    env.group.removeFromParent();
    this.scene.remove(env.group);
    env.group.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    });
    env.owned.forEach((g) => g.dispose());
    env.ownedMats.forEach((m) => m.dispose());
  }

  private buildRig(e: SceneEntity): Rig {
    if (e.kind === 'monster' && e.monsterId) {
      const m = getMonster(e.monsterId);
      return buildMonster(m.shape, m.color, m.id);
    }
    const shirts = { tank: '#7a2a2a', healer: '#e8e0f0', fighter: '#3a6a3a' };
    const t = e.tier;
    if (e.role === 'healer') return buildAdventurer({ weapon: t }, { shirt: shirts.healer, hair: '#e8c860', pants: '#6a5aa0', cape: '#7a6ab0' });
    if (e.role === 'tank') return buildAdventurer({ weapon: t, shield: t, helm: t, body: t, legs: t }, { shirt: shirts.tank, cape: '#5a1a1a' });
    return buildAdventurer({ weapon: t, shield: t, body: t }, { shirt: shirts.fighter, hair: '#2a1a0a', cape: '#2a4a2a' });
  }

  private ensurePlayer() {
    if (this.actors.has(PLAYER_KEY)) return;
    const a = this.createActor(PLAYER_KEY, buildAdventurer(this.gear), [PLAYER_HOME.x, PLAYER_HOME.z]);
    a.sig = JSON.stringify(this.gear);
    a.path = [];
  }

  private createActor(key: string, rig: Rig, slot: [number, number], e?: SceneEntity): Actor {
    const scale = e?.monsterId ? getMonster(e.monsterId).scale ?? 1 : 1;
    rig.root.scale.multiplyScalar(scale);
    const home = new THREE.Vector3(slot[0], 0, slot[1]);
    const a: Actor = {
      key, rig, scale, home, pos: home.clone(), path: [{ x: slot[0], z: slot[1] }], facing: e?.kind === 'monster' ? 0 : Math.PI,
      attackT: -1, hurtT: -1, deadT: e?.dead ? 99 : -1, walkPhase: 0, idlePhase: Math.random() * 6, lookAt: null, sig: '', castT: -1,
    };
    this.tagRig(rig, key);
    rig.root.position.copy(a.pos);
    if (e?.dead) rig.root.visible = false;
    this.actorGroup.add(rig.root);
    this.actors.set(key, a);
    return a;
  }

  private tagRig(rig: Rig, key: string) {
    rig.root.userData.key = key;
    rig.root.traverse((o) => {
      o.userData.key = key;
      const m = o as THREE.Mesh;
      if (m.isMesh) m.receiveShadow = false;
    });
  }

  private replaceRig(a: Actor, rig: Rig, sig: string) {
    this.actorGroup.remove(a.rig.root);
    rig.root.scale.multiplyScalar(a.scale);
    this.tagRig(rig, a.key);
    a.rig = rig;
    a.sig = sig;
    this.actorGroup.add(rig.root);
  }

  private syncTool() {
    const p = this.actors.get(PLAYER_KEY);
    if (!p) return;
    showTool(p.rig, this.activity && this.actionActive ? TOOL_FOR[this.activity.action] : null);
  }

  /** Route the player to `to` (clamped & bridge-aware) and report `key` on arrival. */
  private walkPlayer(to: Vec2, key: string | null) {
    const p = this.actors.get(PLAYER_KEY);
    if (!p) return;
    if (this.mode === 'overworld') {
      // Seamless cross-region pathing (corridors, archways and bridges).
      const dest = clampToWorldWalkable(to);
      this.goal = { key, x: dest.x, z: dest.z };
      p.path = findWorldPath({ x: p.pos.x, z: p.pos.z }, dest);
      return;
    }
    const dest = clampToWalkable(this.nav, to);
    this.goal = { key, x: dest.x, z: dest.z };
    p.path = findPath(this.nav, { x: p.pos.x, z: p.pos.z }, dest);
  }

  /** Re-plan for the current activity (walk to the node's stand point). */
  private applyActivity(force: boolean) {
    const a = this.activity;
    const node = a ? this.nodeRef(a.spot) : undefined;
    this.actionActive = false;
    this.actionT = 0;
    if (a && node) {
      const stand = this.standPoint(node.n);
      if (force || this.goal?.key !== a.spot) this.walkPlayer(stand, a.spot);
    } else if (this.goal?.key && this.goal.key.startsWith('res:')) {
      this.cancelGoal();
    }
    this.syncTool();
  }

  /**
   * Stop / Flee: the player halts where it stands (waypoints dropped) and puts the tool away.
   * Only called when the cancelled goal is a monster / resource, so a fresh free-walk
   * (goal key `null`) is never interrupted.
   */
  private cancelGoal() {
    this.goal = null;
    const p = this.actors.get(PLAYER_KEY);
    if (p) p.path = [];
    this.actionActive = false;
    this.actionT = 0;
    this.syncTool();
  }

  private standPoint(node: NodeVisual): Vec2 {
    if (this.mode === 'overworld') {
      const w = worldResourceStand(node.key);
      if (w) return w;
    }
    const res = this.zone ? findStand(this.zone, node.key) : null;
    const ref = this.nodeRef(node.key);
    return res ?? { x: ref?.x ?? node.root.position.x, z: (ref?.z ?? node.root.position.z) + 1 };
  }

  private updateFacing() {
    const target = this.targetKey ? this.actors.get(this.targetKey) : undefined;
    const player = this.actors.get(PLAYER_KEY);
    for (const a of this.actors.values()) {
      if (a.key === PLAYER_KEY) a.lookAt = target ? target.key : null;
      else if (this.isMonsterKey(a.key)) a.lookAt = target?.key === a.key || !target ? PLAYER_KEY : null;
      else a.lookAt = target ? target.key : null; // allies face the target
    }
    if (!player) return;
    if (this.opts.walkToTarget) {
      if (target && target.deadT < 0) {
        if (this.goal?.key !== target.key) {
          // Approach from whichever side the player is on (pathing crosses the bridge when needed).
          const dir = new THREE.Vector3().subVectors(player.pos, target.home).setY(0);
          if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
          dir.normalize();
          const reach = 0.9 + target.rig.radius * target.scale;
          this.walkPlayer({ x: target.home.x + dir.x * reach, z: target.home.z + dir.z * reach }, target.key);
        }
      } else if (this.goal?.key && !isStickyGoal(this.goal.key)) {
        // Target gone (Flee / Stop / dead): stop where we are (free roaming — no snapping back home).
        this.cancelGoal();
      }
    } else {
      // Party formation: hold the home slot.
      player.path = [{ x: PLAYER_HOME.x, z: PLAYER_HOME.z }];
    }
  }

  private isMonsterKey(key: string) {
    const a = this.actors.get(key);
    return !!a && a.sig.startsWith('monster');
  }

  private start() {
    if (this.running) return;
    this.running = true;
    this.timer.reset();
    const loop = (ts: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.timer.update(ts);
      this.tick(Math.min(0.05, this.timer.getDelta()));
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private onVisibility = () => {
    if (document.hidden) this.stop();
    else this.start();
  };

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Portrait screens get a wider FOV so the arena still fits.
    this.camera.fov = w / h < 0.9 ? 55 : 42;
    this.camera.updateProjectionMatrix();
  }

  private tick(dt: number) {
    this.elapsed += dt;
    const t = this.elapsed;
    if (this.env) animateZone(this.env, t, dt);
    // Overworld: only visible chunks animate (far ones are paused).
    if (this.mode === 'overworld') {
      const scrolled = new Set<THREE.Texture>();
      for (const c of this.chunks.values()) if (c.visible) animateZone(c.env, t, dt, scrolled);
      if (this.seams) animateSeams(this.seams, t);
    }
    if (this.gateCooldown > 0) this.gateCooldown = Math.max(0, this.gateCooldown - dt);
    for (const a of this.actors.values()) this.animateActor(a, dt, t);
    this.animateNpcs(dt, t);
    if (this.vfx) for (const l of this.lootPiles.values()) if (l.root.visible) this.vfx.animatePile(l.root, t);
    if (this.mode === 'overworld') {
      this.trackRegion();
      this.cullT += dt;
      if (this.cullT >= CULL_INTERVAL) {
        this.cullT = 0;
        this.updateChunks();
      }
      this.blendBiomes();
    }
    const flash = this.vfx ? this.vfx.update(dt) : 0;
    if (this.env || this.mode === 'overworld') this.hemi.intensity = this.baseHemiI + flash;

    // target ring: monster target, else the node being worked
    const target = this.targetKey ? this.actors.get(this.targetKey) : undefined;
    const node = this.activity ? this.nodeRef(this.activity.spot) : undefined;
    if (target && target.deadT < 0) {
      this.ring.visible = true;
      this.ring.position.set(target.pos.x, target.pos.y + 0.06, target.pos.z);
      const s = Math.max(0.6, target.rig.radius * target.scale * 1.1);
      this.ring.scale.setScalar(s * (1 + 0.05 * Math.sin(t * 5)));
      this.ring.rotation.y += dt;
    } else if (node) {
      this.ring.visible = true;
      this.ring.position.set(node.x, this.surfaceAt(node) + 0.06, node.z);
      this.ring.scale.setScalar(node.n.radius * 1.15 * (1 + 0.05 * Math.sin(t * 5)));
      this.ring.rotation.y += dt;
    } else this.ring.visible = false;

    // ground click ring: expand + fade
    if (this.clickT >= 0) {
      this.clickT += dt;
      const p = this.clickT / 0.55;
      if (p >= 1) {
        this.clickT = -1;
        this.clickRing.visible = false;
        this.clickDot.visible = false;
      } else {
        this.clickRing.scale.setScalar(0.6 + p * 1.5);
        (this.clickRing.material as THREE.MeshBasicMaterial).opacity = 1 - p;
        this.clickDot.material.opacity = 0.9 * (1 - p);
        this.clickDot.scale.setScalar(0.7 * (1 - p * 0.5));
      }
    }

    // camera: smooth damped follow of the player
    this.yaw += (this.yawTarget - this.yaw) * Math.min(1, dt * 10);
    const player = this.actors.get(PLAYER_KEY);
    const follow = this.opts.walkToTarget !== false && !!this.opts.onGround;
    const fx = player ? (follow ? player.pos.x : player.pos.x * 0.6) : 0;
    const fz = player ? (follow ? player.pos.z - 1.2 : player.pos.z * 0.6 - 1) : -1;
    const k = 1 - Math.exp(-dt * 3.2);
    this.focus.x += (fx - this.focus.x) * k;
    this.focus.z += (fz - this.focus.z) * k;
    const portrait = this.width / this.height < 0.9;
    const dist = portrait ? 16 : 13;
    const pitch = 0.88; // ~50°
    this.camera.position.set(
      this.focus.x + Math.sin(this.yaw) * Math.cos(pitch) * dist,
      Math.sin(pitch) * dist,
      this.focus.z + Math.cos(this.yaw) * Math.cos(pitch) * dist,
    );
    this.camera.lookAt(this.focus.x, 0.6, this.focus.z);

    // sun + shadow frustum follow the focus, snapped to shadow texels to avoid shimmering
    const texel = (SHADOW_HALF * 2) / this.sun.shadow.mapSize.x;
    const sx = Math.round(this.focus.x / texel) * texel;
    const sz = Math.round(this.focus.z / texel) * texel;
    this.sun.target.position.set(sx, 0, sz);
    this.sun.position.set(sx + 9, 16, sz + 7);
    // The shared overworld sky dome travels with the camera focus (it is far bigger than the view).
    if (this.sky && this.mode === 'overworld') this.sky.mesh.position.set(this.focus.x, 0, this.focus.z);

    this.renderer.render(this.scene, this.camera);
    this.frameListeners.forEach((fn) => fn());
  }

  private animateActor(a: Actor, dt: number, t: number) {
    const { rig } = a;
    const isPlayer = a.key === PLAYER_KEY;
    // death: tip over and sink, then hide
    if (a.deadT >= 0) {
      a.deadT += dt;
      const k = Math.min(1, a.deadT / 0.5);
      rig.root.rotation.z = (Math.PI / 2) * k * (isPlayer ? -1 : 1);
      rig.body.position.y = -Math.max(0, a.deadT - 0.6) * 0.8;
      if (a.deadT > 1.6) rig.root.visible = false;
      return;
    }

    // movement along waypoints
    let moving = false;
    let budget = dt * (isPlayer ? WALK_SPEED : 4.2);
    while (a.path.length && budget > 0) {
      const wp = a.path[0];
      const dx = wp.x - a.pos.x;
      const dz = wp.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.04) {
        a.path.shift();
        continue;
      }
      const step = Math.min(d, budget);
      a.pos.x += (dx / d) * step;
      a.pos.z += (dz / d) * step;
      budget -= step;
      moving = true;
      a.facing = lerpAngle(a.facing, Math.atan2(dx, dz), Math.min(1, dt * 12));
      if (step >= d) a.path.shift();
    }
    a.pos.y = this.surfaceAt(a.pos);
    if (moving) a.walkPhase += dt * 11;
    else a.walkPhase *= 0.85;

    if (isPlayer && !moving && this.goal) {
      // Arrived: report once, then start the gathering animation if applicable.
      const key = this.goal.key;
      this.goal = null;
      if (key && isNpcKey(key)) {
        this.opts.onNpc?.(key.slice(4) as NpcId);
      } else if (key && isGateKey(key)) {
        // Overworld archways are open roads: arriving on the far side is all there is to it.
        if (this.mode !== 'overworld') this.fireGate(key.slice(5));
      } else if (key && isStationKey(key)) {
        const st = this.stationMap.get(key);
        if (st) {
          a.facing = Math.atan2(st.def.pos.x + st.ox - a.pos.x, st.def.pos.z + st.oz - a.pos.z);
          this.opts.onStation?.(st.def.kind);
        }
      } else if (key && isLootKey(key)) {
        // Reached a tapped pile; skip if walking over it already tried this visit.
        if (!this.lootInside.has(key) && this.lootPiles.has(key)) this.pickupLoot(key);
      } else if (key) {
        if (this.activity && key === this.activity.spot) {
          this.actionActive = true;
          this.actionT = 0;
          this.syncTool();
        }
        this.opts.onArrive?.(key);
      }
    }
    if (isPlayer && this.lootPiles.size) this.checkLootWalkOver(a.pos, moving);
    // Walk-into trigger: stepping inside a gate's trigger radius travels (after the spawn cooldown).
    if (isPlayer && this.zone && this.mode === 'instance' && this.gateCooldown <= 0 && !this.gateFired) {
      const gate = findTriggeredGate(this.zone, a.pos);
      if (gate) this.fireGate(gate.id);
    }

    if (!moving) {
      const look = a.lookAt ? this.actors.get(a.lookAt) : undefined;
      let lx: number | null = null;
      let lz = 0;
      if (look) {
        lx = look.pos.x - a.pos.x;
        lz = look.pos.z - a.pos.z;
      } else if (isPlayer && this.actionActive && this.activity) {
        const n = this.nodeRef(this.activity.spot);
        if (n) {
          lx = n.x - a.pos.x;
          lz = n.z - a.pos.z;
        }
      }
      if (lx !== null && Math.hypot(lx, lz) > 1e-3) a.facing = lerpAngle(a.facing, Math.atan2(lx, lz), Math.min(1, dt * 8));
    }

    a.idlePhase += dt;
    let attack = -1;
    let lunge = 0;
    if (a.attackT >= 0) {
      a.attackT += dt;
      const p = a.attackT / 0.42;
      if (p >= 1) a.attackT = -1;
      else {
        attack = p;
        // archers stand their ground; melee lunges into the swing
        lunge = rig.activeTool === 'bow' ? 0 : Math.sin(p * Math.PI) * 0.35;
      }
    }
    let cast = -1;
    if (a.castT >= 0) {
      a.castT += dt;
      if (a.castT >= CAST_DURATION) a.castT = -1;
      else cast = a.castT / CAST_DURATION;
    }
    const acting = isPlayer && this.actionActive && !!this.activity && !moving;
    if (acting) this.actionT += dt;
    animateRig(rig, {
      cast,
      t,
      dt,
      moving,
      walkPhase: a.walkPhase,
      idlePhase: a.idlePhase,
      attack,
      action: acting ? this.activity!.action : 'none',
      actionPhase: this.actionT,
    });

    // hurt: quick squash + knockback
    let knock = 0;
    if (a.hurtT >= 0) {
      a.hurtT += dt;
      const p = a.hurtT / 0.25;
      if (p >= 1) {
        a.hurtT = -1;
        rig.body.scale.set(1, 1, 1);
      } else {
        const k = Math.sin(p * Math.PI);
        knock = -k * 0.15;
        rig.body.scale.set(1 + k * 0.08, 1 - k * 0.1, 1 + k * 0.08);
      }
    }

    rig.root.rotation.y = a.facing;
    const fwdX = Math.sin(a.facing);
    const fwdZ = Math.cos(a.facing);
    rig.root.position.set(a.pos.x + fwdX * (lunge + knock), a.pos.y, a.pos.z + fwdZ * (lunge + knock));
  }

  private fireGate(id: string) {
    if (this.gateFired) return;
    this.gateFired = true;
    this.goal = null;
    const p = this.actors.get(PLAYER_KEY);
    if (p) p.path = [];
    this.opts.onGate?.(id);
  }

  /** Idle breathing; NPCs turn their head / body towards the hero when it comes close. */
  private animateNpcs(dt: number, t: number) {
    const p = this.actors.get(PLAYER_KEY);
    for (const n of this.npcs) {
      if (!n.root.visible) continue;
      n.idlePhase += dt;
      let want = 0;
      if (p) {
        const dx = p.pos.x - n.root.position.x;
        const dz = p.pos.z - n.root.position.z;
        if (Math.hypot(dx, dz) < 4.5) want = Math.atan2(dx, dz);
      }
      n.facing = lerpAngle(n.facing, want, Math.min(1, dt * 3));
      n.rig.root.rotation.y = n.facing;
      animateRig(n.rig, { t, dt, moving: false, walkPhase: 0, idlePhase: n.idlePhase, attack: -1, action: 'none', actionPhase: 0 });
    }
  }

  // -------------------------------------------------------------- input

  private bindInput() {
    this.inputBound = true;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onCancel);
    el.addEventListener('lostpointercapture', this.onCancel);
  }

  private unbindInput() {
    this.inputBound = false;
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onDown);
    el.removeEventListener('pointermove', this.onMove);
    el.removeEventListener('pointerup', this.onUp);
    el.removeEventListener('pointercancel', this.onCancel);
    el.removeEventListener('lostpointercapture', this.onCancel);
  }

  private onDown = (e: PointerEvent) => {
    if (this.pointer.down) return;
    this.pointer = { down: true, id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, dragged: false };
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  private onMove = (e: PointerEvent) => {
    if (!this.pointer.down || e.pointerId !== this.pointer.id) return;
    const dx = e.clientX - this.pointer.x;
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    // 2D displacement: a vertical swipe (page scroll on iPhone) is a drag, never a tap.
    if (isDrag(this.pointer.startX, this.pointer.startY, e.clientX, e.clientY)) this.pointer.dragged = true;
    if (this.pointer.dragged) {
      this.yawTarget -= (dx / Math.max(200, this.width)) * Math.PI * 1.2;
      this.yaw = this.yawTarget;
    }
  };

  private onUp = (e: PointerEvent) => {
    if (!this.pointer.down || e.pointerId !== this.pointer.id) return;
    // Check the final displacement too: pointermove may be coalesced/skipped during a fast swipe.
    const wasDrag = this.pointer.dragged || isDrag(this.pointer.startX, this.pointer.startY, e.clientX, e.clientY);
    this.resetPointer();
    if (!wasDrag) this.pick(e.clientX, e.clientY);
  };

  /** pointercancel (browser took over for scrolling) / lostpointercapture: never pick afterwards. */
  private onCancel = (e?: PointerEvent) => {
    if (e && this.pointer.down && e.pointerId !== this.pointer.id) return;
    this.resetPointer();
  };

  private resetPointer() {
    this.pointer = { down: false, id: -1, x: 0, y: 0, startX: 0, startY: 0, dragged: false };
  }

  private pick(clientX: number, clientY: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const ndc = new THREE.Vector2((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const monsters = [...this.actors.values()].filter((a) => a.key !== PLAYER_KEY && a.deadT < 0 && this.isMonsterKey(a.key));
    const hits = this.raycaster.intersectObjects(monsters.map((a) => a.rig.root), true);
    const monsterKey: string | undefined = hits[0]?.object.userData.key;
    if (monsterKey) return this.opts.onPick?.(monsterKey);

    const npcs = this.npcs.filter((n) => n.root.visible);
    if (npcs.length) {
      const npcHit: string | undefined = this.raycaster.intersectObjects(npcs.map((n) => n.root), true)[0]?.object.userData.key;
      if (npcHit) return this.tapNpc(npcHit);
    }
    const gates = [...this.gateMap.values()].filter((g) => this.shown(g.zone)).map((g) => g.v);
    if (gates.length && (this.opts.onGate || this.mode === 'overworld')) {
      const gh = this.raycaster.intersectObjects(gates.map((g) => g.root), true)[0];
      let o: THREE.Object3D | null = gh?.object ?? null;
      while (o && !o.userData.gateId) o = o.parent;
      if (o) return this.tapGate(o.userData.gateId as string);
    }

    if (this.lootPiles.size && this.opts.onGround) {
      const lh: string | undefined = this.raycaster.intersectObjects([...this.lootPiles.values()].filter(l => l.root.visible).map((l) => l.root), true)[0]?.object.userData.key;
      if (lh) return this.tapLoot(lh);
    }
    const stations = [...this.stationMap.values()].filter((x) => this.shown(x.zone)).map((x) => x.v);
    if (stations.length && this.opts.onStation) {
      const sh: string | undefined = this.raycaster.intersectObjects(stations.map((x) => x.root), true)[0]?.object.userData.key;
      if (sh) return this.tapStation(sh);
    }

    const nodes = [...this.nodeMap.values()].filter((x) => this.shown(x.zone)).map((x) => x.v);
    if (this.opts.onResource && nodes.length) {
      const nh = this.raycaster.intersectObjects(nodes.map((n) => n.root), true);
      const nodeKey: string | undefined = nh[0]?.object.userData.key;
      if (nodeKey) return this.opts.onResource(nodeKey);
    }

    // forgiving touch: nearest monster (48px) or resource (40px) to the tap
    const tmp = { x: 0, y: 0, visible: false };
    let best = 48;
    let key: string | undefined;
    for (const a of monsters) {
      this.project(a.key, tmp, 0.5);
      const d = Math.hypot(tmp.x - sx, tmp.y - sy);
      if (tmp.visible && d < best) {
        best = d;
        key = a.key;
      }
    }
    if (key) return this.opts.onPick?.(key);
    best = 44;
    for (const n of npcs) {
      this.project(n.key, tmp, 0.55);
      const d = Math.hypot(tmp.x - sx, tmp.y - sy);
      if (tmp.visible && d < best) {
        best = d;
        key = n.key;
      }
    }
    if (key) return this.tapNpc(key);
    if (this.opts.onGround) {
      best = 40;
      for (const lk of this.lootPiles.keys()) {
        this.project(lk, tmp, 0.3);
        const d = Math.hypot(tmp.x - sx, tmp.y - sy);
        if (tmp.visible && d < best) {
          best = d;
          key = lk;
        }
      }
      if (key) return this.tapLoot(key);
    }
    if (this.opts.onResource) {
      best = 40;
      for (const n of nodes) {
        this.project(n.key, tmp, 0.4);
        const d = Math.hypot(tmp.x - sx, tmp.y - sy);
        if (tmp.visible && d < best) {
          best = d;
          key = n.key;
        }
      }
      if (key) return this.opts.onResource(key);
    }

    // free tap-to-walk on the ground
    const grounds = this.mode === 'overworld'
      ? [...this.chunks.values()].filter((c) => c.visible).map((c) => c.env.ground)
      : this.env ? [this.env.ground] : [];
    if (!this.opts.onGround || !grounds.length) return;
    const gh = this.raycaster.intersectObjects(grounds, false)[0];
    let point: Vec2 | null = gh ? { x: gh.point.x, z: gh.point.z } : null;
    if (!point) {
      // Fallback: intersect the y=0 plane (e.g. tapping over the water surface).
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const v = this.raycaster.ray.intersectPlane(plane, this.tmpV);
      point = v ? { x: v.x, z: v.z } : null;
    }
    if (!point) return;
    const dest = this.mode === 'overworld' ? clampToWorldWalkable(point) : clampToWalkable(this.nav, point);
    this.walkPlayer(dest, null);
    this.actionActive = false;
    this.syncTool();
    this.clickT = 0;
    this.clickRing.visible = true;
    this.clickDot.visible = true;
    const y = this.surfaceAt(dest) + 0.05;
    this.clickRing.position.set(dest.x, y, dest.z);
    this.clickDot.position.set(dest.x, y + 0.1, dest.z);
    this.opts.onGround(dest.x, dest.z);
  }

  /** Yellow click-ring feedback at a destination. */
  private showClick(dest: Vec2) {
    this.clickT = 0;
    this.clickRing.visible = true;
    this.clickDot.visible = true;
    const y = this.surfaceAt(dest) + 0.05;
    this.clickRing.position.set(dest.x, y, dest.z);
    this.clickDot.position.set(dest.x, y + 0.1, dest.z);
  }

  private clampDest(p: Vec2): Vec2 {
    return this.mode === 'overworld' ? clampToWorldWalkable(p) : clampToWalkable(this.nav, p);
  }

  /** Tapped an NPC: drop the current activity, walk up to it, then report onNpc on arrival. */
  tapNpc(key: string) {
    const npc = this.nearestNpc(key);
    const p = this.actors.get(PLAYER_KEY);
    if (!npc || !p) return;
    const dest = this.clampDest(npcTalkPoint(npc.npc, { x: p.pos.x, z: p.pos.z }));
    this.opts.onGround?.(dest.x, dest.z);
    this.walkPlayer(dest, key);
    this.actionActive = false;
    this.syncTool();
    this.showClick(dest);
  }

  /** Tapped a ground loot pile: walk onto it; arrival reports `loot:<n>` (the game picks it up). */
  tapLoot(key: string) {
    const l = this.lootPiles.get(key);
    if (!l?.root.visible) return;
    // An explicit tap always gets a fresh pickup attempt (even when already standing on the pile).
    this.lootInside.delete(key);
    const dest = this.clampDest({ x: l.x, z: l.z });
    this.opts.onGround?.(dest.x, dest.z);
    this.walkPlayer(dest, key);
    this.actionActive = false;
    this.syncTool();
    this.showClick(dest);
  }

  /** Tapped the furnace / anvil: walk to its stand point, then report onStation on arrival. */
  tapStation(key: string) {
    const st = this.stationMap.get(key);
    if (!st) return;
    const dest = this.clampDest({ x: st.def.stand.x + st.ox, z: st.def.stand.z + st.oz });
    this.opts.onGround?.(dest.x, dest.z);
    this.walkPlayer(dest, key);
    this.actionActive = false;
    this.syncTool();
    this.showClick(dest);
  }

  /**
   * Tapped a gate archway. Overworld: walk straight through the open archway and down the border road
   * to the matching entrance on the far side (no teleport — onRegionChange reports the crossing).
   * Instance: walk into it; the trigger (or arrival) travels through.
   */
  tapGate(id: string) {
    const ref = this.gateMap.get(id);
    if (!ref) return;
    const gate = ref.v;
    let dest: Vec2;
    if (this.mode === 'overworld') {
      const g: ZoneGate = gate.gate;
      const far = getGateSpawnPoint(g.targetZone, g.spawnGateId);
      dest = clampToWorldWalkable(far ? localToWorld(g.targetZone, far) : { x: gate.root.position.x + ref.ox, z: gate.root.position.z + ref.oz });
    } else dest = clampToWalkable(this.nav, gate.gate.pos);
    this.opts.onGround?.(dest.x, dest.z);
    this.walkPlayer(dest, gateKey(id));
    this.actionActive = false;
    this.syncTool();
    this.showClick(dest);
  }
}

function findStand(zone: SceneZone, key: string): Vec2 | null {
  return resourcesFor(zone).find((r) => r.key === key)?.stand ?? null;
}

function lerpAngle(a: number, b: number, t: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
