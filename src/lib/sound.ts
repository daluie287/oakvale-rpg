/**
 * Retro procedural SFX — 100 % offline Web Audio synthesis (no audio files).
 *
 * - The AudioContext is only created / resumed inside a real user gesture (pointerdown / touchend /
 *   click / keydown; see `installAudioUnlock`), which is what iOS Safari requires. The gesture
 *   listeners stay attached until `resume()` has actually brought the context to `running`, and are
 *   re-armed whenever the context later leaves `running` (iOS suspends / "interrupts" it on calls,
 *   tab switches, the lock screen …).
 * - Every `play*` call is a silent no-op (returns false) without Web Audio (jsdom / SSR / old
 *   browsers), before the unlock, while the context is not `running` (so nodes never pile up on a
 *   suspended context), or while muted (`setSoundEnabled(false)`); nothing ever throws.
 * - Sounds are tiny oscillator / noise graphs that stop and disconnect themselves.
 */
import type { SpellId } from '../engine/magic.ts';

type Ctor = new () => AudioContext;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let enabled = true;

const listeners = new Set<() => void>();
let notified = false;

export function getSharedAudioContext() {
  return ctx?.state === 'running' ? ctx : null;
}

export function onAudioUnlocked(cb: () => void) {
  listeners.add(cb);
  if (getSharedAudioContext()) cb();
  else {
    armUnlock();
    resumeCtx();
  }
  return () => { listeners.delete(cb); };
}

function running() {
  disarmUnlock();
  if (notified) return;
  notified = true;
  listeners.forEach(cb => cb());
}

/** SFX bus volume. */
export const MASTER_VOLUME = 0.32;

function audioCtor(): Ctor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Web Audio exists in this environment. */
export function soundSupported(): boolean {
  return audioCtor() !== null;
}

export function setSoundEnabled(on: boolean) {
  enabled = on;
  if (ctx && master) {
    const gain = master.gain;
    const volume = on ? MASTER_VOLUME : 0;
    if (gain.setTargetAtTime) gain.setTargetAtTime(volume, ctx.currentTime, 0.005);
    else if (gain.setValueAtTime) gain.setValueAtTime(volume, ctx.currentTime);
    else gain.value = volume;
  }
  if (!on && !listeners.size && ctx && ctx.state === 'running') void ctx.suspend?.().catch(() => undefined);
  if (on && ctx && ctx.state !== 'running') {
    // Outside a gesture iOS may refuse the resume: keep the gesture listeners armed until it works.
    armUnlock();
    resumeCtx();
  }
}

export function isSoundEnabled() {
  return enabled;
}

/** True once a user gesture has created the AudioContext. */
export function audioUnlocked() {
  return ctx !== null;
}

/**
 * Create (or resume) the AudioContext. Must run inside a user gesture on iOS; returns whether audio is
 * now available. Safe to call repeatedly.
 */
export function unlockAudio(): boolean {
  const C = audioCtor();
  if (!C) return false;
  try {
    if (ctx && ctx.state === 'closed') {
      ctx = null;
      master = null;
      noiseBuf = null;
    }
    if (!ctx) {
      const ac = new C();
      ctx = ac;
      // iOS can suspend / interrupt the context at any time: re-arm the gesture unlock when it does.
      ac.addEventListener?.('statechange', () => {
        if (ctx !== ac) return;
        if (ac.state === 'running') running();
        else {
          notified = false;
          if (enabled || listeners.size) armUnlock();
        }
      });
      master = ctx.createGain();
      master.gain.value = enabled ? MASTER_VOLUME : 0;
      master.connect(ctx.destination);
      // A one-sample silent blip inside the gesture fully unlocks iOS Safari's output.
      const b = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(master);
      src.start(0);
    }
    if (ctx.state === 'running') running();
    else resumeCtx();
    return true;
  } catch {
    ctx = null;
    master = null;
    return false;
  }
}

/** Ask the context to resume; the unlock listeners come off only once it is really `running`. */
function resumeCtx() {
  const ac = ctx;
  if (!ac || ac.state === 'running' || ac.state === 'closed') return;
  try {
    void ac.resume?.().then(
      () => {
        if (ctx === ac && ac.state === 'running') running();
      },
      () => undefined,
    );
  } catch {
    /* ignore — the next gesture tries again */
  }
}

/** Gestures that count as user activation for audio on iOS Safari / Chrome (touchend, not touchstart). */
export const UNLOCK_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'] as const;

let unlockTarget: EventTarget | null = null;
let unlockArmed = false;

function onUnlockGesture() {
  if (!enabled && !listeners.size) return;
  unlockAudio();
}

function armUnlock() {
  if (!unlockTarget || unlockArmed) return;
  unlockArmed = true;
  for (const e of UNLOCK_EVENTS) unlockTarget.addEventListener(e, onUnlockGesture, { capture: true, passive: true });
}

function disarmUnlock() {
  if (!unlockTarget || !unlockArmed) return;
  unlockArmed = false;
  for (const e of UNLOCK_EVENTS) unlockTarget.removeEventListener(e, onUnlockGesture, true);
}

/** True while the gesture listeners are attached (waiting for a `running` context). */
export function audioUnlockPending() {
  return unlockArmed;
}

/**
 * Unlock audio on user gestures (capture phase, so the game's own handlers still run). The listeners
 * stay until the context is `running` and come back whenever it is suspended / interrupted again.
 * Returns a cleanup that removes them.
 */
export function installAudioUnlock(target: EventTarget | null = typeof window === 'undefined' ? null : window): () => void {
  if (!target || !soundSupported()) return () => undefined;
  disarmUnlock();
  unlockTarget = target;
  if (!ctx || ctx.state !== 'running') armUnlock();
  return () => {
    if (unlockTarget !== target) return;
    disarmUnlock();
    unlockTarget = null;
  };
}

/** Test hook: forget the context (next unlock creates a new one). */
export function resetAudioForTests() {
  try {
    void ctx?.close?.();
  } catch {
    /* ignore */
  }
  disarmUnlock();
  unlockTarget = null;
  ctx = null;
  master = null;
  noiseBuf = null;
  notified = false;
  enabled = true;
}

/** The live context, or null when muted / locked / unsupported. */
function live(): { ac: AudioContext; out: GainNode } | null {
  if (!enabled || !ctx || !master) return null;
  // Suspended / interrupted / closed: scheduling nodes now would only queue them up (and leak them).
  if (ctx.state !== 'running') return null;
  return { ac: ctx, out: master };
}

// ------------------------------------------------------------------ tiny synth helpers

interface ToneOpts {
  type?: OscillatorType;
  /** Start / end frequency (Hz) — exponential slide. */
  freq: number;
  to?: number;
  dur: number;
  gain?: number;
  /** Seconds from now. */
  at?: number;
  attack?: number;
}

function tone(a: { ac: AudioContext; out: GainNode }, o: ToneOpts) {
  const { ac, out } = a;
  const t0 = ac.currentTime + (o.at ?? 0);
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = o.type ?? 'square';
  osc.frequency.setValueAtTime(o.freq, t0);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + o.dur);
  const peak = o.gain ?? 0.5;
  const atk = o.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  osc.connect(g);
  g.connect(out);
  osc.start(t0);
  osc.stop(t0 + o.dur + 0.02);
  osc.onended = () => {
    osc.disconnect();
    g.disconnect();
  };
}

function noise(a: { ac: AudioContext; out: GainNode }, o: { dur: number; gain?: number; at?: number; filter?: BiquadFilterType; freq?: number; to?: number; q?: number }) {
  const { ac, out } = a;
  if (!noiseBuf) {
    const len = Math.floor(ac.sampleRate * 0.6);
    noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    let seed = 1;
    for (let i = 0; i < len; i++) {
      seed = (seed * 16807) % 2147483647;
      d[i] = (seed / 2147483647) * 2 - 1;
    }
  }
  const t0 = ac.currentTime + (o.at ?? 0);
  const src = ac.createBufferSource();
  src.buffer = noiseBuf;
  const f = ac.createBiquadFilter();
  f.type = o.filter ?? 'bandpass';
  f.frequency.setValueAtTime(o.freq ?? 1800, t0);
  if (o.to) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.to), t0 + o.dur);
  f.Q.value = o.q ?? 1;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.gain ?? 0.5, t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
  src.connect(f);
  f.connect(g);
  g.connect(out);
  src.start(t0);
  src.stop(t0 + o.dur + 0.02);
  src.onended = () => {
    src.disconnect();
    f.disconnect();
    g.disconnect();
  };
}

/** Run a sound recipe safely: false when muted / locked / unsupported or if anything throws. */
function play(recipe: (a: { ac: AudioContext; out: GainNode }) => void): boolean {
  const a = live();
  if (!a) return false;
  try {
    recipe(a);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the sound set

/** Melee hit: a metallic clash (bright noise burst) over a low thud. */
export function playSwordHit(): boolean {
  return play((a) => {
    noise(a, { dur: 0.09, gain: 0.45, filter: 'highpass', freq: 2600 });
    tone(a, { type: 'square', freq: 150, to: 55, dur: 0.12, gain: 0.35 });
    tone(a, { type: 'triangle', freq: 1900, to: 1500, dur: 0.07, gain: 0.12, at: 0.005 });
  });
}

/** Bow release: a plucked, falling twang with a little string buzz. */
export function playBowTwang(): boolean {
  return play((a) => {
    tone(a, { type: 'triangle', freq: 420, to: 160, dur: 0.22, gain: 0.5 });
    tone(a, { type: 'sawtooth', freq: 210, to: 95, dur: 0.12, gain: 0.12 });
    noise(a, { dur: 0.05, gain: 0.18, filter: 'highpass', freq: 3500, at: 0.18 });
  });
}

/** Spell cast: Fireball whoosh, Frost chime, Lightning crackle, Arcane zap. */
export function playSpell(spellId: SpellId): boolean {
  return play((a) => {
    switch (spellId) {
      case 'fireball':
        noise(a, { dur: 0.45, gain: 0.5, filter: 'lowpass', freq: 300, to: 2400, q: 2 });
        tone(a, { type: 'sawtooth', freq: 90, to: 55, dur: 0.4, gain: 0.18 });
        break;
      case 'frost_blast':
        [1318.5, 1760, 2093].forEach((f, i) => tone(a, { type: 'sine', freq: f, dur: 0.35, gain: 0.28, at: i * 0.06 }));
        noise(a, { dur: 0.3, gain: 0.1, filter: 'highpass', freq: 5000 });
        break;
      case 'lightning_bolt':
        for (let i = 0; i < 5; i++) noise(a, { dur: 0.05, gain: 0.55, filter: 'bandpass', freq: 1200 + i * 700, q: 3, at: i * 0.035 });
        tone(a, { type: 'square', freq: 70, to: 40, dur: 0.35, gain: 0.3, at: 0.02 });
        break;
      default:
        // arcane bolt / arcane nova: a descending square zap with a crystal ping
        tone(a, { type: 'square', freq: 880, to: 220, dur: 0.18, gain: 0.32 });
        tone(a, { type: 'sine', freq: 1320, dur: 0.2, gain: 0.18, at: 0.04 });
        if (spellId === 'arcane_nova') tone(a, { type: 'triangle', freq: 330, to: 660, dur: 0.35, gain: 0.25, at: 0.05 });
    }
  });
}

/** Mining / smithing / woodcutting: a short bright clink. */
export function playSkillingClink(): boolean {
  return play((a) => {
    tone(a, { type: 'triangle', freq: 1760, to: 1650, dur: 0.12, gain: 0.32 });
    tone(a, { type: 'sine', freq: 2640, dur: 0.08, gain: 0.14 });
    noise(a, { dur: 0.03, gain: 0.2, filter: 'highpass', freq: 4000 });
  });
}

/** Loot pickup chime; `rare` plays a sparkling fanfare. */
export function playLootChime(rare = false): boolean {
  return play((a) => {
    if (!rare) {
      tone(a, { type: 'square', freq: 987.8, dur: 0.08, gain: 0.18 });
      tone(a, { type: 'square', freq: 1318.5, dur: 0.14, gain: 0.18, at: 0.07 });
      return;
    }
    // C E G C' fanfare + high sparkle run
    [523.3, 659.3, 784, 1046.5].forEach((f, i) => tone(a, { type: 'square', freq: f, dur: i === 3 ? 0.5 : 0.14, gain: 0.25, at: i * 0.1 }));
    [2093, 2637, 3136, 2637, 3520].forEach((f, i) => tone(a, { type: 'sine', freq: f, dur: 0.12, gain: 0.1, at: 0.35 + i * 0.06 }));
  });
}

/** Level up: a bright rising arpeggio. */
export function playLevelUp(): boolean {
  return play((a) => {
    [392, 523.3, 659.3, 784, 1046.5].forEach((f, i) => tone(a, { type: 'square', freq: f, dur: i === 4 ? 0.45 : 0.12, gain: 0.22, at: i * 0.09 }));
    tone(a, { type: 'triangle', freq: 261.6, dur: 0.6, gain: 0.2, at: 0.36 });
  });
}

/** v5 Fast Travel / Home Teleport: a retro rising warble with a shimmering whoosh. */
export function playTeleport(): boolean {
  return play((a) => {
    tone(a, { type: 'square', freq: 196, to: 1568, dur: 0.55, gain: 0.22 });
    tone(a, { type: 'triangle', freq: 392, to: 2093, dur: 0.6, gain: 0.16, at: 0.05 });
    noise(a, { dur: 0.6, gain: 0.22, filter: 'bandpass', freq: 600, to: 5200, q: 2 });
    [1568, 2093, 2637].forEach((f, i) => tone(a, { type: 'sine', freq: f, dur: 0.16, gain: 0.1, at: 0.45 + i * 0.07 }));
  });
}
