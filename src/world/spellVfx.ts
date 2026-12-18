/**
 * Lightweight, leak-free 3D spell effects.
 *
 * Every geometry and material is created once per system and shared by all effects; an effect is
 * just a handful of plain `Mesh` objects (no GPU resources of their own) that are removed when it
 * finishes. Fades are done with scale (never per-effect opacity), so materials can stay shared.
 * `clear()` drops all running effects (zone switch); `dispose()` frees the GPU resources (unmount).
 * Nothing here casts or receives shadows, so the mobile shadow-caster budget is untouched.
 */
import * as THREE from 'three';
import type { SpellId } from '../engine/magic.ts';

/** Hard cap on simultaneous effects (oldest dropped first) — mobile-safe. */
export const MAX_SPELL_EFFECTS = 8;
/** How long the celebratory rare-drop loot beam stands (s). */
export const LOOT_BEAM_SECONDS = 4;
/** Arrow flight time (s) — fast and crisp. */
export const ARROW_FLIGHT = 0.2;
/** Height of a loot beam pillar (world units). */
export const LOOT_BEAM_HEIGHT = 7;
/** v5 Fast Travel / Home Teleport ring duration (s). */
export const TELEPORT_SECONDS = 1.1;
/** Height of the teleport light column (world units). */
export const TELEPORT_HEIGHT = 3.2;

type V3 = THREE.Vector3;

interface Part {
  mesh: THREE.Mesh;
  /** Called every frame with effect-local time (s); return false to hide. */
  update: (t: number, mesh: THREE.Mesh) => boolean | void;
}

interface Effect {
  /** Spell id, `arrow`, `lootBeam` or `teleport`. */
  spellId: SpellId | 'arrow' | 'lootBeam' | 'teleport';
  t: number;
  duration: number;
  parts: Part[];
  /** Extra scene brightness added by this effect at time t (lightning flash). */
  flash?: (t: number) => number;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
/** 0 → 1 → 0 bump over [a, b]. */
const bump = (t: number, a: number, b: number) => (t < a || t > b ? 0 : Math.sin(((t - a) / (b - a)) * Math.PI));

function additive(color: string, opacity: number, side: THREE.Side = THREE.FrontSide) {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, side });
}

export class SpellVfxSystem {
  readonly group = new THREE.Group();
  private effects: Effect[] = [];
  private geos: Record<string, THREE.BufferGeometry>;
  private mats: Record<string, THREE.Material>;
  private seed = 1;
  private tmp = new THREE.Vector3();

  constructor(parent: THREE.Object3D) {
    this.group.name = 'spell-vfx';
    this.group.userData.castShadow = false;
    parent.add(this.group);
    this.geos = {
      orb: new THREE.SphereGeometry(1, 16, 12),
      spark: new THREE.IcosahedronGeometry(1, 0),
      shard: new THREE.OctahedronGeometry(1, 0),
      ring: new THREE.RingGeometry(0.82, 1, 40).rotateX(-Math.PI / 2),
      thinRing: new THREE.TorusGeometry(1, 0.05, 6, 40).rotateX(Math.PI / 2),
      // unit bolt segment: height 1 along +y, base at the origin (scaled / oriented per segment)
      bolt: new THREE.CylinderGeometry(1, 1, 1, 5, 1).translate(0, 0.5, 0),
      ray: new THREE.ConeGeometry(1, 1, 4, 1).translate(0, 0.5, 0),
      // arrows: unit shaft / head along +z (oriented per shot)
      arrowShaft: new THREE.CylinderGeometry(1, 1, 1, 5, 1).rotateX(Math.PI / 2),
      arrowHead: new THREE.ConeGeometry(1, 1, 4, 1).rotateX(Math.PI / 2),
      fletch: new THREE.BoxGeometry(1, 1, 1),
      // loot beam pillar: open cylinder, base at the origin, unit height
      beam: new THREE.CylinderGeometry(1, 1, 1, 16, 1, true).translate(0, 0.5, 0),
      // ground loot pile
      satchel: new THREE.SphereGeometry(1, 12, 9),
      coin: new THREE.CylinderGeometry(1, 1, 0.25, 10),
    };
    this.mats = {
      arcaneCore: additive('#b9a8ff', 1),
      arcaneGlow: additive('#7c6cf0', 0.45),
      fireCore: additive('#ffd27a', 1),
      fireGlow: additive('#ff5a1e', 0.55),
      ember: additive('#ff8a2a', 0.95),
      iceCore: new THREE.MeshBasicMaterial({ color: '#e9fbff' }),
      iceGlow: additive('#5ad2f4', 0.5),
      frostRing: additive('#9fe8ff', 0.7, THREE.DoubleSide),
      frostTint: additive('#5ad2f4', 0.22),
      boltCore: additive('#f4feff', 1),
      boltGlow: additive('#7ae8ff', 0.4),
      flash: additive('#dffaff', 0.55),
      novaGold: additive('#ffd36a', 0.75, THREE.DoubleSide),
      novaViolet: additive('#c58cff', 0.65, THREE.DoubleSide),
      arrowWood: new THREE.MeshBasicMaterial({ color: '#9a7448' }),
      arrowSteel: new THREE.MeshBasicMaterial({ color: '#c8ccd2' }),
      arrowFletch: new THREE.MeshBasicMaterial({ color: '#f2eee4' }),
      arrowTrail: additive('#fff2c0', 0.55),
      arrowTrailHot: additive('#ffd24a', 0.8),
      impact: additive('#ffe7a0', 0.9),
      dust: additive('#c8c0b0', 0.35),
      beamGold: additive('#ffd36a', 0.5, THREE.DoubleSide),
      beamViolet: additive('#b066ff', 0.32, THREE.DoubleSide),
      beamCore: additive('#fff6d8', 0.75, THREE.DoubleSide),
      pileLeather: new THREE.MeshLambertMaterial({ color: '#7a5230' }),
      pileTie: new THREE.MeshLambertMaterial({ color: '#d4a843' }),
      pileGold: new THREE.MeshStandardMaterial({ color: '#e0b03a', metalness: 0.7, roughness: 0.35 }),
      pileGlow: additive('#ffe39a', 0.28),
      pileRareGlow: additive('#c58cff', 0.4),
      teleportCore: additive('#d8fbff', 0.8, THREE.DoubleSide),
      teleportBlue: additive('#4aa8ff', 0.55, THREE.DoubleSide),
      teleportCyan: additive('#5ff0f0', 0.7, THREE.DoubleSide),
    };
  }

  /** Number of running effects (tests / debugging). */
  get activeCount() {
    return this.effects.length;
  }

  /** Total meshes currently in the scene for running effects. */
  get meshCount() {
    return this.group.children.length;
  }

  /**
   * Play `spellId` from the caster's hand (`from`) to the target's chest (`to`), both world space.
   * `ground` is the y of the floor under the target.
   */
  play(spellId: SpellId, from: V3, to: V3, ground = 0) {
    const effect =
      spellId === 'fireball' ? this.fireball(from, to, ground)
      : spellId === 'frost_blast' ? this.frost(from, to, ground)
      : spellId === 'lightning_bolt' ? this.lightning(to, ground)
      : spellId === 'arcane_nova' ? this.nova(from, to, ground)
      : this.arcaneBolt(from, to);
    this.add(effect);
  }

  private add(effect: Effect) {
    while (this.effects.length >= MAX_SPELL_EFFECTS) this.finish(this.effects[0]);
    for (const p of effect.parts) {
      p.mesh.visible = false;
      p.mesh.castShadow = false;
      p.mesh.receiveShadow = false;
      p.mesh.frustumCulled = false;
      p.mesh.renderOrder = 4;
      this.group.add(p.mesh);
    }
    this.effects.push(effect);
    this.update(0);
  }

  /**
   * A fletched arrow flies from the bow (`from`) to the target's chest (`to`) after `delay` seconds
   * (the draw), then sparks on impact — or kicks up a little dust beside the target on a miss.
   * `hot` (combat-triangle advantage) gives the trail a brighter gold streak.
   */
  playArrow(from: V3, to: V3, opts: { hit?: boolean; hot?: boolean; delay?: number; ground?: number } = {}) {
    const delay = opts.delay ?? 0;
    const hit = opts.hit !== false;
    const a = from.clone();
    const b = to.clone();
    if (!hit) {
      // a near miss: thud into the ground just past the target
      const dir = this.tmp.subVectors(b, a).setY(0);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      dir.normalize();
      b.set(b.x + dir.x * 0.7 + dir.z * 0.35, (opts.ground ?? 0) + 0.12, b.z + dir.z * 0.7 - dir.x * 0.35);
    }
    const flight = ARROW_FLIGHT;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.tmp.subVectors(b, a).normalize());
    const lift = Math.min(0.35, a.distanceTo(b) * 0.04);
    const pos = (u: number, out: V3) => this.arc(a, b, u, lift, out);
    const back = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const parts: Part[] = [];
    const piece = (geo: string, mat: string, offset: number, sx: number, sy: number, sz: number, roll = 0) => {
      const mesh = this.mesh(geo, mat);
      parts.push({
        mesh,
        update: (t, m) => {
          const u = (t - delay) / flight;
          if (u < 0 || u > 1) return false;
          pos(u, m.position);
          m.position.addScaledVector(back, -offset);
          m.quaternion.copy(q);
          if (roll) m.rotateZ(roll);
          m.scale.set(sx, sy, sz);
        },
      });
    };
    piece('arrowShaft', 'arrowWood', -0.32, 0.014, 0.014, 0.7);
    piece('arrowHead', 'arrowSteel', 0.06, 0.03, 0.03, 0.1);
    piece('fletch', 'arrowFletch', -0.6, 0.006, 0.07, 0.12);
    piece('fletch', 'arrowFletch', -0.6, 0.006, 0.07, 0.12, Math.PI / 2);
    for (let i = 0; i < 3; i++) {
      const lag = 0.03 * (i + 1);
      const mesh = this.mesh('orb', opts.hot ? 'arrowTrailHot' : 'arrowTrail');
      parts.push({
        mesh,
        update: (t, m) => {
          const u = (t - delay - lag) / flight;
          if (u < 0 || u > 1) return false;
          pos(u, m.position);
          m.position.addScaledVector(back, 0.55);
          m.scale.setScalar(0.045 * (1 - i / 3.5));
        },
      });
    }
    const end = delay + flight;
    if (hit) {
      parts.push(this.burst(b, end, 0.2, 'impact', 0.32));
      parts.push(...this.particles(b, end, 0.3, 'impact', 6, 1.8, 1.1, 0.035));
    } else {
      parts.push(this.burst(b, end, 0.3, 'dust', 0.28));
    }
    this.add({ spellId: 'arrow', t: 0, duration: end + 0.32, parts });
  }

  /**
   * Celebratory rare-drop beam: a tall gold core inside a soft violet pillar with shimmer rings
   * spiralling up, standing for LOOT_BEAM_SECONDS (grows in, then thins out). `at` = ground point.
   */
  playLootBeam(at: V3) {
    const parts = this.beamParts(at, (t) => {
      const grow = easeOut(t / 0.35);
      const fade = t > LOOT_BEAM_SECONDS - 0.6 ? 1 - (t - (LOOT_BEAM_SECONDS - 0.6)) / 0.6 : 1;
      return Math.max(0, Math.min(grow, fade));
    });
    parts.push(this.burst(at.clone().setY(at.y + 0.5), 0, 0.45, 'beamGold', 1.2));
    parts.push(...this.particles(at.clone().setY(at.y + 0.3), 0, 1.2, 'beamCore', 10, 0.8, 3.2, 0.05));
    this.add({ spellId: 'lootBeam', t: 0, duration: LOOT_BEAM_SECONDS, parts });
  }

  /**
   * v5 Fast Travel / Home Teleport: a glowing blue / cyan vertical ring column at ground point `at` —
   * stacked rings sweep up a light pillar while a ground ring flashes outward, then everything thins
   * away by scale (shared geometries / materials, no shadows). Played at both ends of a teleport.
   */
  playTeleport(at: V3) {
    const x = at.x;
    const y = at.y;
    const z = at.z;
    const H = TELEPORT_HEIGHT;
    const D = TELEPORT_SECONDS;
    const strength = (t: number) => Math.max(0, Math.min(easeOut(t / 0.18), 1 - Math.max(0, t - (D - 0.4)) / 0.4));
    const parts: Part[] = [
      {
        mesh: this.mesh('beam', 'teleportBlue'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          m.position.set(x, y, z);
          m.rotation.y = t * 3;
          m.scale.set(0.7 * s, H * (0.6 + 0.4 * easeOut(t / 0.3)), 0.7 * s);
        },
      },
      {
        mesh: this.mesh('beam', 'teleportCore'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          m.position.set(x, y, z);
          m.scale.set(0.16 * s * (1 + 0.3 * Math.sin(t * 24)), H * 1.1, 0.16 * s * (1 + 0.3 * Math.sin(t * 24)));
        },
      },
      this.groundRing(at, y, 0, 0.7, 'teleportCyan', 0.3, 1.8),
    ];
    for (let i = 0; i < 4; i++) {
      parts.push({
        mesh: this.mesh('thinRing', i % 2 ? 'teleportBlue' : 'teleportCyan'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          const u = (t * 1.6 + i / 4) % 1;
          m.position.set(x, y + 0.1 + u * H, z);
          m.rotation.set(0, t * 5 + i, 0);
          const r = (0.95 - u * 0.4) * s;
          m.scale.set(r, 1.4, r);
        },
      });
    }
    parts.push(...this.particles(at.clone().setY(y + 0.2), 0, 0.9, 'teleportCyan', 8, 0.5, 3.6, 0.05));
    this.add({ spellId: 'teleport', t: 0, duration: D, parts });
  }

  /** Alias of `playTeleport` (v5 API name). */
  playTeleportEffect(at: V3) {
    this.playTeleport(at);
  }

  /** Running teleport rings (tests). */
  get teleportCount() {
    return this.effects.filter((e) => e.spellId === 'teleport').length;
  }

  /** Running loot beams (tests). */
  get beamCount() {
    return this.effects.filter((e) => e.spellId === 'lootBeam').length;
  }

  /** Running arrows (tests). */
  get arrowCount() {
    return this.effects.filter((e) => e.spellId === 'arrow').length;
  }

  /**
   * A ground loot pile: leather satchel + coins with a soft shimmer; rare piles keep a pulsing loot
   * beam. Plain meshes over the shared resources (nothing to dispose per pile; no shadows).
   * Animate with `animatePile`.
   */
  buildLootPile(rare: boolean): THREE.Group {
    const g = new THREE.Group();
    g.userData.rare = rare;
    const add = (geo: string, mat: string, x: number, y: number, z: number, sx: number, sy = sx, sz = sx) => {
      const m = this.mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.castShadow = false;
      m.receiveShadow = false;
      g.add(m);
      return m;
    };
    add('satchel', 'pileLeather', 0, 0.16, 0, 0.2, 0.17, 0.17);
    add('satchel', 'pileTie', 0, 0.31, 0, 0.06, 0.04, 0.06);
    add('coin', 'pileGold', 0.22, 0.03, 0.08, 0.07, 0.25, 0.07);
    add('coin', 'pileGold', 0.25, 0.08, 0.04, 0.07, 0.25, 0.07);
    add('coin', 'pileGold', -0.2, 0.03, 0.12, 0.07, 0.25, 0.07);
    const glow = add('orb', rare ? 'pileRareGlow' : 'pileGlow', 0, 0.2, 0, 0.45);
    glow.userData.shimmer = true;
    if (rare) {
      const beam = new THREE.Group();
      beam.userData.beam = true;
      for (const p of this.beamParts(new THREE.Vector3(), () => 0.75)) {
        p.mesh.castShadow = false;
        p.mesh.userData.update = p.update;
        beam.add(p.mesh);
      }
      g.add(beam);
    }
    return g;
  }

  /** Per-frame shimmer / beam pulse for a pile built by buildLootPile. */
  animatePile(pile: THREE.Group, t: number) {
    for (const c of pile.children) {
      if (c.userData.shimmer) c.scale.setScalar(0.42 + 0.06 * Math.sin(t * 4 + pile.id));
      if (c.userData.beam) {
        for (const m of c.children) {
          const up = m.userData.update as Part['update'] | undefined;
          if (up) m.visible = up(t, m as THREE.Mesh) !== false;
        }
      }
    }
  }

  /** Advance all effects; returns the extra scene light to add this frame (lightning flash). */
  update(dt: number): number {
    let flash = 0;
    for (const e of [...this.effects]) {
      e.t += dt;
      if (e.t >= e.duration) {
        this.finish(e);
        continue;
      }
      for (const p of e.parts) p.mesh.visible = p.update(e.t, p.mesh) !== false;
      if (e.flash) flash += e.flash(e.t);
    }
    return flash;
  }

  /** Remove every running effect (zone switch). Shared resources stay for reuse. */
  clear() {
    for (const e of [...this.effects]) this.finish(e);
  }

  /** Free all GPU resources and detach from the scene (unmount). */
  dispose() {
    this.clear();
    this.group.removeFromParent();
    Object.values(this.geos).forEach((g) => g.dispose());
    Object.values(this.mats).forEach((m) => m.dispose());
  }

  // ------------------------------------------------------------------ internals

  private finish(e: Effect) {
    for (const p of e.parts) this.group.remove(p.mesh);
    e.parts.length = 0;
    this.effects = this.effects.filter((x) => x !== e);
  }

  private rand() {
    // tiny deterministic LCG so effects never depend on Math.random (stable in tests)
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  private mesh(geo: string, mat: string) {
    return new THREE.Mesh(this.geos[geo], this.mats[mat]);
  }

  /** Point along a gently arcing flight from `a` to `b` at progress u. */
  private arc(a: V3, b: V3, u: number, lift: number, out: V3) {
    out.lerpVectors(a, b, u);
    out.y += Math.sin(u * Math.PI) * lift;
    return out;
  }

  /** Projectile + trailing sparks; returns parts and the flight time. */
  private projectile(from: V3, to: V3, flight: number, lift: number, core: [string, string, number], glow: [string, string, number], trail: [string, string, number] | null, spin = false): Part[] {
    const a = from.clone();
    const b = to.clone();
    const parts: Part[] = [];
    const pos = (t: number, out: V3) => this.arc(a, b, easeOut(t / flight) * 0.15 + (t / flight) * 0.85, lift, out);
    const c = this.mesh(core[0], core[1]);
    parts.push({
      mesh: c,
      update: (t, m) => {
        if (t > flight) return false;
        pos(t, m.position);
        m.scale.setScalar(core[2]);
        if (spin) {
          m.rotation.y = t * 14;
          m.rotation.z = t * 9;
          m.scale.set(core[2] * 0.7, core[2] * 1.6, core[2] * 0.7);
        }
      },
    });
    const g = this.mesh(glow[0], glow[1]);
    parts.push({
      mesh: g,
      update: (t, m) => {
        if (t > flight) return false;
        pos(t, m.position);
        m.scale.setScalar(glow[2] * (1 + 0.15 * Math.sin(t * 40)));
      },
    });
    if (trail) {
      for (let i = 0; i < 7; i++) {
        const delay = 0.035 * (i + 1);
        const jx = (this.rand() - 0.5) * 0.25;
        const jy = (this.rand() - 0.5) * 0.25;
        const jz = (this.rand() - 0.5) * 0.25;
        const s = this.mesh(trail[0], trail[1]);
        parts.push({
          mesh: s,
          update: (t, m) => {
            const tt = t - delay;
            if (tt < 0 || tt > flight) return false;
            pos(tt, m.position);
            m.position.x += jx;
            m.position.y += jy;
            m.position.z += jz;
            m.scale.setScalar(trail[2] * (1 - i / 8));
          },
        });
      }
    }
    return parts;
  }

  /** Expanding burst sphere at `at`, starting at `start` seconds. */
  private burst(at: V3, start: number, dur: number, mat: string, size: number): Part {
    const p = at.clone();
    return {
      mesh: this.mesh('orb', mat),
      update: (t, m) => {
        const u = (t - start) / dur;
        if (u < 0 || u > 1) return false;
        m.position.copy(p);
        m.scale.setScalar(size * (0.3 + 0.9 * easeOut(u)) * (1 - u * u));
      },
    };
  }

  /** Flat ground ring expanding from r0 to r1. */
  private groundRing(at: V3, ground: number, start: number, dur: number, mat: string, r0: number, r1: number, geo = 'ring'): Part {
    const x = at.x;
    const z = at.z;
    return {
      mesh: this.mesh(geo, mat),
      update: (t, m) => {
        const u = (t - start) / dur;
        if (u < 0 || u > 1) return false;
        m.position.set(x, ground + 0.07, z);
        const r = r0 + (r1 - r0) * easeOut(u);
        const thin = 1 - u * 0.85;
        m.scale.set(r, geo === 'ring' ? 1 : thin, r);
      },
    };
  }

  /** Particles radiating from `at` (embers / starburst). */
  private particles(at: V3, start: number, dur: number, mat: string, n: number, speed: number, rise: number, size: number): Part[] {
    const parts: Part[] = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2 + this.rand() * 0.6;
      const up = 0.3 + this.rand() * 0.7;
      const v = new THREE.Vector3(Math.cos(ang) * speed * (0.6 + this.rand() * 0.6), up * rise, Math.sin(ang) * speed * (0.6 + this.rand() * 0.6));
      const p0 = at.clone();
      parts.push({
        mesh: this.mesh('spark', mat),
        update: (t, m) => {
          const u = (t - start) / dur;
          if (u < 0 || u > 1) return false;
          const tt = t - start;
          m.position.set(p0.x + v.x * tt, p0.y + v.y * tt, p0.z + v.z * tt);
          m.rotation.set(tt * 6, tt * 4, 0);
          m.scale.setScalar(size * (1 - u));
        },
      });
    }
    return parts;
  }

  /**
   * Loot beam pillar parts at ground point `at`: gold core, violet outer pillar and three shimmer rings
   * rising and rotating. `strength(t)` (0..1) scales the pillar's width (fade by scale, shared materials).
   */
  private beamParts(at: V3, strength: (t: number) => number): Part[] {
    const x = at.x;
    const y = at.y;
    const z = at.z;
    const H = LOOT_BEAM_HEIGHT;
    const parts: Part[] = [
      {
        mesh: this.mesh('beam', 'beamViolet'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          m.position.set(x, y, z);
          m.rotation.y = t * 0.8;
          m.scale.set(0.42 * s * (1 + 0.06 * Math.sin(t * 6)), H, 0.42 * s * (1 + 0.06 * Math.sin(t * 6)));
        },
      },
      {
        mesh: this.mesh('beam', 'beamGold'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          m.position.set(x, y, z);
          m.scale.set(0.2 * s, H * 0.92, 0.2 * s);
        },
      },
      {
        mesh: this.mesh('beam', 'beamCore'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          m.position.set(x, y, z);
          m.scale.set(0.07 * s * (1 + 0.25 * Math.sin(t * 11)), H * 0.85, 0.07 * s * (1 + 0.25 * Math.sin(t * 11)));
        },
      },
    ];
    for (let i = 0; i < 3; i++) {
      parts.push({
        mesh: this.mesh('thinRing', i === 1 ? 'novaViolet' : 'beamGold'),
        update: (t, m) => {
          const s = strength(t);
          if (s <= 0.001) return false;
          const u = (t * 0.45 + i / 3) % 1;
          m.position.set(x, y + 0.2 + u * H * 0.6, z);
          m.rotation.set(0.25 * Math.sin(t * 2 + i), t * 2.4 + i, 0);
          const r = (0.55 - u * 0.3) * s;
          m.scale.set(r, 1, r);
        },
      });
    }
    return parts;
  }

  private arcaneBolt(from: V3, to: V3): Effect {
    const flight = 0.38;
    const parts = this.projectile(from, to, flight, 0.35, ['orb', 'arcaneCore', 0.12], ['orb', 'arcaneGlow', 0.26], ['spark', 'arcaneGlow', 0.07]);
    parts.push(this.burst(to, flight, 0.25, 'arcaneGlow', 0.55));
    parts.push(...this.particles(to, flight, 0.35, 'arcaneCore', 6, 1.6, 1.2, 0.05));
    return { spellId: 'arcane_bolt', t: 0, duration: flight + 0.4, parts };
  }

  private fireball(from: V3, to: V3, ground: number): Effect {
    const flight = 0.45;
    const parts = this.projectile(from, to, flight, 0.6, ['orb', 'fireCore', 0.15], ['orb', 'fireGlow', 0.32], ['spark', 'ember', 0.08]);
    parts.push(this.burst(to, flight, 0.4, 'fireGlow', 1.1));
    parts.push(this.burst(to, flight, 0.25, 'fireCore', 0.55));
    parts.push(...this.particles(to, flight, 0.8, 'ember', 10, 0.9, 2.4, 0.07));
    parts.push(this.groundRing(to, ground, flight, 0.4, 'fireGlow', 0.3, 1.4));
    return { spellId: 'fireball', t: 0, duration: flight + 0.85, parts };
  }

  private frost(from: V3, to: V3, ground: number): Effect {
    const flight = 0.42;
    const parts = this.projectile(from, to, flight, 0.3, ['shard', 'iceCore', 0.1], ['orb', 'iceGlow', 0.22], ['shard', 'iceGlow', 0.05], true);
    parts.push(this.groundRing(to, ground, flight, 0.6, 'frostRing', 0.3, 1.6));
    parts.push(this.groundRing(to, ground, flight + 0.08, 0.55, 'iceGlow', 0.2, 1.1, 'thinRing'));
    // brief frost tint: a translucent icy shell around the target
    const p = to.clone();
    parts.push({
      mesh: this.mesh('orb', 'frostTint'),
      update: (t, m) => {
        const u = (t - flight) / 0.7;
        if (u < 0 || u > 1) return false;
        m.position.copy(p);
        m.scale.set(0.75, 1.05, 0.75).multiplyScalar(1 - u * u * 0.9);
      },
    });
    // a crown of ice crystals jutting from the ring
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const x = to.x + Math.cos(ang) * 0.75;
      const z = to.z + Math.sin(ang) * 0.75;
      parts.push({
        mesh: this.mesh('shard', 'iceCore'),
        update: (t, m) => {
          const u = (t - flight - 0.05) / 0.6;
          if (u < 0 || u > 1) return false;
          const s = bump(u, 0, 1);
          m.position.set(x, ground + 0.15 * s, z);
          m.rotation.set(0, ang, 0.3);
          m.scale.set(0.06 * s, 0.22 * s, 0.06 * s);
        },
      });
    }
    return { spellId: 'frost_blast', t: 0, duration: flight + 0.75, parts };
  }

  private lightning(to: V3, ground: number): Effect {
    // jagged multi-segment bolt from high above down onto the target
    const pts: V3[] = [];
    const segs = 7;
    const top = ground + 8;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const j = i === 0 || i === segs ? 0 : 0.55 * (1 - u * 0.5);
      pts.push(new THREE.Vector3(to.x + (this.rand() - 0.5) * j * 2, top + (ground + 0.2 - top) * u, to.z + (this.rand() - 0.5) * j * 2));
    }
    const parts: Part[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    const strike = 0.06;
    for (let i = 0; i < segs; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dir = this.tmp.subVectors(b, a);
      const len = dir.length();
      const q = new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize());
      for (const [mat, w] of [['boltCore', 0.035], ['boltGlow', 0.11]] as const) {
        const start = (i / segs) * strike;
        parts.push({
          mesh: this.mesh('bolt', mat),
          update: (t, m) => {
            if (t < start || t > 0.42) return false;
            m.position.copy(a);
            m.quaternion.copy(q);
            const flicker = t > 0.18 ? (Math.sin(t * 90) > -0.2 ? 1 : 0.25) : 1;
            m.scale.set(w * flicker, len, w * flicker);
          },
        });
      }
    }
    parts.push(this.burst(to, strike, 0.3, 'flash', 1.6));
    parts.push(this.groundRing(to, ground, strike, 0.35, 'boltGlow', 0.2, 1.3));
    parts.push(...this.particles(to, strike, 0.4, 'boltCore', 8, 2.4, 1.6, 0.045));
    return {
      spellId: 'lightning_bolt', t: 0, duration: 0.55, parts,
      flash: (t) => (t < strike ? 0 : 2.2 * Math.max(0, 1 - (t - strike) / 0.22)),
    };
  }

  private nova(from: V3, to: V3, ground: number): Effect {
    const reach = Math.max(1.8, Math.hypot(to.x - from.x, to.z - from.z) + 1);
    const parts: Part[] = [];
    // shockwave rings rolling out from the caster
    parts.push(this.groundRing(from, ground, 0, 0.55, 'novaGold', 0.4, reach));
    parts.push(this.groundRing(from, ground, 0.12, 0.55, 'novaViolet', 0.3, reach * 0.85));
    parts.push(this.groundRing(from, ground + 0.5, 0.05, 0.5, 'novaGold', 0.3, reach * 0.7, 'thinRing'));
    // starburst on the target
    const hit = 0.32;
    parts.push(this.burst(to, hit, 0.35, 'novaViolet', 1.2));
    parts.push(this.burst(to, hit, 0.25, 'novaGold', 0.6));
    const p = to.clone();
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const tilt = (i % 2 ? 0.5 : -0.3) + Math.PI / 2;
      parts.push({
        mesh: this.mesh('ray', i % 2 ? 'novaViolet' : 'novaGold'),
        update: (t, m) => {
          const u = (t - hit) / 0.4;
          if (u < 0 || u > 1) return false;
          m.position.copy(p);
          m.rotation.set(0, ang, tilt);
          const s = bump(u, 0, 1);
          m.scale.set(0.06 * s, 1.3 * easeOut(u), 0.06 * s);
        },
      });
    }
    parts.push(...this.particles(to, hit, 0.55, 'novaGold', 10, 2.2, 1.4, 0.06));
    return { spellId: 'arcane_nova', t: 0, duration: hit + 0.6, parts };
  }
}
