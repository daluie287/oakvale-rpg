/**
 * Lightweight Three.js scene for the classic angled-camera world view.
 * Owns the renderer, camera, zone environment, characters and animations.
 * React talks to it through a small imperative API (see WorldViewport3D).
 */
import * as THREE from 'three';
import { getMonster } from '../engine/monsters.ts';
import type { TierId } from '../engine/items.ts';
import { basic, buildAdventurer, buildMonster, disposeCaches, type GearTints, type Rig } from './builders.ts';
import { buildZone, type SceneZone, type ZoneEnv } from './zones.ts';

import { isDrag, PLAYER_KEY } from './constants.ts';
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

interface Actor {
  key: string;
  rig: Rig;
  scale: number;
  home: THREE.Vector3;
  pos: THREE.Vector3;
  dest: THREE.Vector3;
  facing: number;
  attackT: number;
  hurtT: number;
  deadT: number; // <0 alive; >=0 seconds since death
  walkPhase: number;
  idlePhase: number;
  lookAt: string | null;
  sig: string;
}


const MONSTER_SLOTS: [number, number][] = [[0, -2.2], [-2.6, -1.2], [2.6, -1.2], [-1.4, -4.2], [1.6, -4.4]];
const BOSS_SLOT: [number, number] = [0, -4.6];
const ALLY_SLOTS: [number, number][] = [[-1.8, 2.7], [1.8, 2.7], [0, 3.8], [-3, 3.6]];
const PLAYER_HOME = new THREE.Vector3(0, 0, 2.4);

export interface SceneOptions {
  onPick?: (key: string) => void;
  /** Player walks over to its target (solo combat). In PQ, party holds formation. */
  walkToTarget?: boolean;
}

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private container: HTMLElement;
  private opts: SceneOptions;
  private zone: SceneZone | null = null;
  private env: ZoneEnv | null = null;
  private hemi = new THREE.HemisphereLight('#fff', '#444', 1.5);
  private sun = new THREE.DirectionalLight('#fff', 2);
  private actors = new Map<string, Actor>();
  private actorGroup = new THREE.Group();
  private ring: THREE.Mesh;
  private targetKey: string | null = null;
  private raf = 0;
  private clock = new THREE.Clock();
  private elapsed = 0;
  private running = false;
  private yaw = 0;
  private yawTarget = 0;
  private focus = new THREE.Vector3();
  private ro: ResizeObserver | null = null;
  private width = 1;
  private height = 1;
  private frameListeners = new Set<() => void>();
  private pointer = { down: false, id: -1, x: 0, y: 0, startX: 0, startY: 0, dragged: false };
  private raycaster = new THREE.Raycaster();
  private gear: GearTints = {};

  constructor(container: HTMLElement, opts: SceneOptions = {}) {
    this.container = container;
    this.opts = opts;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 80);
    this.sun.position.set(6, 12, 5);
    this.scene.add(this.hemi, this.sun, this.actorGroup);

    const ringGeo = new THREE.RingGeometry(0.75, 0.95, 24).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(ringGeo, basic('#ffd34a', 0.9));
    this.ring.visible = false;
    this.scene.add(this.ring);

    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.bindInput();
    document.addEventListener('visibilitychange', this.onVisibility);
    this.ensurePlayer();
    this.start();
  }

  // -------------------------------------------------------------- public API

  setZone(zone: SceneZone) {
    if (zone === this.zone) return;
    this.zone = zone;
    if (this.env) {
      this.scene.remove(this.env.group);
      this.env.owned.forEach((g) => g.dispose());
      this.env.ownedMats.forEach((m) => m.dispose());
    }
    this.env = buildZone(zone);
    this.scene.add(this.env.group);
    this.scene.background = new THREE.Color(this.env.sky);
    this.scene.fog = new THREE.Fog(this.env.fog[0], this.env.fog[1], this.env.fog[2]);
    this.hemi.color.set(this.env.hemi[0]);
    this.hemi.groundColor.set(this.env.hemi[1]);
    this.hemi.intensity = this.env.hemi[2];
    this.sun.color.set(this.env.sun[0]);
    this.sun.intensity = this.env.sun[1];
    const player = this.actors.get(PLAYER_KEY);
    if (player) {
      player.pos.copy(PLAYER_HOME);
      player.dest.copy(PLAYER_HOME);
    }
  }

  setPlayerGear(gear: GearTints) {
    const sig = JSON.stringify(gear);
    if (sig === JSON.stringify(this.gear)) return;
    this.gear = gear;
    const p = this.actors.get(PLAYER_KEY);
    if (p) this.replaceRig(p, buildAdventurer(gear), sig);
  }

  setEntities(list: SceneEntity[]) {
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
        a = this.createActor(e.key, this.buildRig(e), slot, e);
        a.sig = sig;
      } else if (a.sig !== sig) {
        this.replaceRig(a, this.buildRig(e), sig);
      }
      a.home.set(slot[0], 0, slot[1]);
      if (a.deadT < 0) a.dest.copy(a.home);
      if (e.dead && a.deadT < 0) a.deadT = 0;
      if (!e.dead && a.deadT >= 0) this.revive(a);
    }
    for (const [key, a] of this.actors) {
      if (!keep.has(key)) {
        this.actorGroup.remove(a.rig.root);
        this.actors.delete(key);
      }
    }
    this.updateFacing();
  }

  setTarget(key: string | null) {
    this.targetKey = key;
    this.updateFacing();
  }

  /** Attack swing (and a lunge) for the given actor. */
  playAttack(key: string) {
    const a = this.actors.get(key);
    if (a && a.deadT < 0) a.attackT = 0;
  }

  playHurt(key: string) {
    const a = this.actors.get(key);
    if (a && a.deadT < 0) a.hurtT = 0;
  }

  playDeath(key: string) {
    const a = this.actors.get(key);
    if (a && a.deadT < 0) a.deadT = 0;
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

  /** Screen position (CSS px within container) above an actor's head. */
  project(key: string, out: { x: number; y: number; visible: boolean }, heightFrac = 1.05) {
    const a = this.actors.get(key);
    if (!a) {
      out.visible = false;
      return out;
    }
    const v = new THREE.Vector3(a.pos.x, a.pos.y + a.rig.height * a.scale * heightFrac, a.pos.z);
    v.project(this.camera);
    out.x = ((v.x + 1) / 2) * this.width;
    out.y = ((1 - v.y) / 2) * this.height;
    out.visible = v.z < 1 && a.rig.root.visible;
    return out;
  }

  onFrame(fn: () => void) {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  dispose() {
    this.stop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ro?.disconnect();
    this.unbindInput();
    if (this.env) {
      this.env.owned.forEach((g) => g.dispose());
      this.env.ownedMats.forEach((m) => m.dispose());
    }
    this.ring.geometry.dispose();
    this.scene.clear();
    disposeCaches();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.frameListeners.clear();
  }

  // -------------------------------------------------------------- internals

  private buildRig(e: SceneEntity): Rig {
    if (e.kind === 'monster' && e.monsterId) {
      const m = getMonster(e.monsterId);
      return buildMonster(m.shape, m.color, m.id);
    }
    const shirts = { tank: '#7a2a2a', healer: '#e8e0f0', fighter: '#3a6a3a' };
    const t = e.tier;
    if (e.role === 'healer') return buildAdventurer({ helm: undefined, weapon: t }, { shirt: shirts.healer, hair: '#e8c860', pants: '#6a5aa0' });
    if (e.role === 'tank') return buildAdventurer({ weapon: t, shield: t, helm: t, body: t, legs: t }, { shirt: shirts.tank });
    return buildAdventurer({ weapon: t, shield: t, body: t }, { shirt: shirts.fighter, hair: '#2a1a0a' });
  }

  private ensurePlayer() {
    if (this.actors.has(PLAYER_KEY)) return;
    const a = this.createActor(PLAYER_KEY, buildAdventurer(this.gear), [PLAYER_HOME.x, PLAYER_HOME.z]);
    a.sig = JSON.stringify(this.gear);
  }

  private createActor(key: string, rig: Rig, slot: [number, number], e?: SceneEntity): Actor {
    const scale = e?.monsterId ? getMonster(e.monsterId).scale ?? 1 : 1;
    rig.root.scale.multiplyScalar(scale);
    const home = new THREE.Vector3(slot[0], 0, slot[1]);
    const a: Actor = {
      key, rig, scale, home, pos: home.clone(), dest: home.clone(), facing: e?.kind === 'monster' ? 0 : Math.PI,
      attackT: -1, hurtT: -1, deadT: e?.dead ? 99 : -1, walkPhase: 0, idlePhase: Math.random() * 6, lookAt: null, sig: '',
    };
    rig.root.userData.key = key;
    rig.root.traverse((o) => (o.userData.key = key));
    rig.root.position.copy(a.pos);
    if (e?.dead) rig.root.visible = false;
    this.actorGroup.add(rig.root);
    this.actors.set(key, a);
    return a;
  }

  private replaceRig(a: Actor, rig: Rig, sig: string) {
    this.actorGroup.remove(a.rig.root);
    rig.root.scale.multiplyScalar(a.scale);
    rig.root.userData.key = a.key;
    rig.root.traverse((o) => (o.userData.key = a.key));
    a.rig = rig;
    a.sig = sig;
    this.actorGroup.add(rig.root);
  }

  private updateFacing() {
    const target = this.targetKey ? this.actors.get(this.targetKey) : undefined;
    const player = this.actors.get(PLAYER_KEY);
    for (const a of this.actors.values()) {
      if (a.key === PLAYER_KEY) a.lookAt = target ? target.key : null;
      else if (this.actors.get(a.key)?.rig && this.isMonsterKey(a.key)) a.lookAt = target?.key === a.key || !target ? PLAYER_KEY : null;
      else a.lookAt = target ? target.key : null; // allies face the target
    }
    if (player && this.opts.walkToTarget) {
      if (target && target.deadT < 0) {
        const dir = new THREE.Vector3().subVectors(PLAYER_HOME, target.home).setY(0).normalize();
        const reach = 0.9 + target.rig.radius * target.scale;
        player.dest.copy(target.home).addScaledVector(dir, reach);
      } else player.dest.copy(PLAYER_HOME);
    }
  }

  private isMonsterKey(key: string) {
    const a = this.actors.get(key);
    return !!a && a.sig.startsWith('monster');
  }

  private start() {
    if (this.running) return;
    this.running = true;
    this.clock.getDelta();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      this.tick(Math.min(0.05, this.clock.getDelta()));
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
    if (this.env) {
      for (const f of this.env.flickers) f.light.intensity = f.base * (0.78 + 0.14 * Math.sin(t * 13 + f.base) + 0.08 * Math.sin(t * 29));
      for (const s of this.env.spinners) s.rotation.z += dt * 0.6;
      this.env.group.traverse((o) => {
        if (o.userData.flame) o.scale.y = 0.85 + 0.2 * Math.sin(t * 18 + o.id);
        else if (o.userData.ember !== undefined) {
          o.position.y += dt * 0.6;
          if (o.position.y > 5) o.position.y = 0.3;
        }
      });
    }
    for (const a of this.actors.values()) this.animateActor(a, dt, t);

    // target ring
    const target = this.targetKey ? this.actors.get(this.targetKey) : undefined;
    if (target && target.deadT < 0) {
      this.ring.visible = true;
      this.ring.position.set(target.pos.x, 0.06, target.pos.z);
      const s = Math.max(0.6, target.rig.radius * target.scale * 1.1);
      this.ring.scale.setScalar(s * (1 + 0.05 * Math.sin(t * 5)));
      this.ring.rotation.y += dt;
    } else this.ring.visible = false;

    // camera: classic angled view orbiting the player
    this.yaw += (this.yawTarget - this.yaw) * Math.min(1, dt * 10);
    const player = this.actors.get(PLAYER_KEY);
    const fx = player ? player.pos.x * 0.6 : 0;
    const fz = player ? player.pos.z * 0.6 - 1 : -1;
    this.focus.x += (fx - this.focus.x) * Math.min(1, dt * 3);
    this.focus.z += (fz - this.focus.z) * Math.min(1, dt * 3);
    const portrait = this.width / this.height < 0.9;
    const dist = portrait ? 14.5 : 12;
    const pitch = 0.88; // ~50°
    this.camera.position.set(
      this.focus.x + Math.sin(this.yaw) * Math.cos(pitch) * dist,
      Math.sin(pitch) * dist,
      this.focus.z + Math.cos(this.yaw) * Math.cos(pitch) * dist,
    );
    this.camera.lookAt(this.focus.x, 0.6, this.focus.z);

    this.renderer.render(this.scene, this.camera);
    this.frameListeners.forEach((fn) => fn());
  }

  private animateActor(a: Actor, dt: number, t: number) {
    const { rig } = a;
    // death: tip over and sink, then hide
    if (a.deadT >= 0) {
      a.deadT += dt;
      const k = Math.min(1, a.deadT / 0.5);
      rig.root.rotation.z = (Math.PI / 2) * k * (a.key === PLAYER_KEY ? -1 : 1);
      rig.body.position.y = -Math.max(0, a.deadT - 0.6) * 0.8;
      if (a.deadT > 1.6) rig.root.visible = false;
      return;
    }

    // movement
    const toDest = new THREE.Vector3().subVectors(a.dest, a.pos).setY(0);
    const dist = toDest.length();
    const moving = dist > 0.05;
    if (moving) {
      const step = Math.min(dist, dt * 4.2);
      a.pos.addScaledVector(toDest.normalize(), step);
      a.walkPhase += dt * 11;
      a.facing = lerpAngle(a.facing, Math.atan2(toDest.x, toDest.z), Math.min(1, dt * 12));
    } else {
      a.walkPhase *= 0.85;
      const look = a.lookAt ? this.actors.get(a.lookAt) : undefined;
      if (look) {
        const d = new THREE.Vector3().subVectors(look.pos, a.pos);
        a.facing = lerpAngle(a.facing, Math.atan2(d.x, d.z), Math.min(1, dt * 8));
      }
    }
    const swing = Math.sin(a.walkPhase) * (moving ? 0.7 : 0);
    if (rig.legL) rig.legL.rotation.x = swing;
    if (rig.legR) rig.legR.rotation.x = -swing;

    // idle breathing / bob
    a.idlePhase += dt;
    rig.body.position.y = moving ? Math.abs(Math.sin(a.walkPhase)) * 0.06 : Math.sin(a.idlePhase * 2) * 0.02;
    if (rig.wings) rig.wings.forEach((w, i) => (w.rotation.z = (i ? -1 : 1) * (0.2 + Math.sin(t * 4 + i) * 0.25)));

    // attack: arm swing + lunge toward target
    let lunge = 0;
    if (a.attackT >= 0) {
      a.attackT += dt;
      const p = a.attackT / 0.42;
      if (p >= 1) a.attackT = -1;
      else {
        const k = Math.sin(p * Math.PI);
        lunge = k * 0.35;
        if (rig.quadruped) {
          if (rig.head) rig.head.rotation.x = k * 0.5;
        } else if (rig.armR) {
          // wind up then slash down
          rig.armR.rotation.x = p < 0.35 ? -2.6 * (p / 0.35) : -2.6 + 3.2 * ((p - 0.35) / 0.65);
        }
      }
    } else {
      if (rig.armR && !rig.quadruped) rig.armR.rotation.x = moving ? -swing : -0.25 + Math.sin(a.idlePhase * 2) * 0.04;
      if (rig.head && rig.quadruped) rig.head.rotation.x = Math.sin(a.idlePhase * 1.5) * 0.08;
    }
    if (rig.armL && !rig.quadruped) rig.armL.rotation.x = moving ? swing : -0.35;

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

  // -------------------------------------------------------------- input

  private bindInput() {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onCancel);
    el.addEventListener('lostpointercapture', this.onCancel);
  }

  private unbindInput() {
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
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const roots = [...this.actors.values()].filter((a) => a.key !== PLAYER_KEY && a.deadT < 0 && this.isMonsterKey(a.key)).map((a) => a.rig.root);
    const hits = this.raycaster.intersectObjects(roots, true);
    let key: string | undefined = hits[0]?.object.userData.key;
    if (!key) {
      // forgiving touch: nearest monster to the tap within 48px
      let best = 48;
      const tmp = { x: 0, y: 0, visible: false };
      for (const a of this.actors.values()) {
        if (a.key === PLAYER_KEY || a.deadT >= 0 || !this.isMonsterKey(a.key)) continue;
        this.project(a.key, tmp, 0.5);
        const d = Math.hypot(tmp.x - (clientX - rect.left), tmp.y - (clientY - rect.top));
        if (tmp.visible && d < best) {
          best = d;
          key = a.key;
        }
      }
    }
    if (key) this.opts.onPick?.(key);
  }
}

function lerpAngle(a: number, b: number, t: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
