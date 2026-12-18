import type { ZoneId } from '../engine/monsters.ts';
import { getSharedAudioContext, onAudioUnlocked } from './sound.ts';

export type Track = ZoneId | 'boss';
type Voice = 'lute' | 'flute' | 'keys' | 'strings' | 'organ' | 'drum' | 'bell';
type Note = { step: number; pitch: number; length: number; voice: Voice };
type Score = { seconds: number; steps: number; notes: Note[] };

// Scale degrees, one chord and melodic starting point per bar. Steps are eighth notes.
const themes = {
  farm: [62, 88, '15341625 14635251', '35756532 34675321'],
  woods: [55, 152, '14156525 16415351', '53672543 15642721'],
  crypt: [50, 62, '16643571 14627551', '30051004 00603021'],
  peak: [52, 124, '16714375 16436751', '15736452 35647521'],
  boss: [52, 144, '11465751 66427151', '31562743 65324721'],
} as const;

export function compose(track: Track): Score {
  const [tonic, bpm, roots, lead] = themes[track];
  const beats = track === 'woods' ? 6 : 8;
  const scale = track === 'farm' || track === 'woods' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10];
  const notes: Note[] = [];
  for (let bar = 0; bar < 16; bar++) {
    const root = Number(roots.replace(' ', '')[bar]) - 1;
    const tune = Number(lead.replace(' ', '')[bar]) - 1;
    function add(voice: Voice, at: number, degree: number, length: number) {
      const pitch = tonic + scale[(degree + 70) % 7] + 12 * Math.floor(degree / 7);
      notes.push({ voice, step: bar * beats + at, pitch, length });
    }
    const bass = root - 7;
    if (track === 'farm') {
      [bass, root, root + 2, root + 4, bass + 4, root + 2, root].forEach((d, i) => add('lute', i, d, 2.7));
      add('flute', 0, tune, 3.8);
      if (bar % 4 === 3) {
        [4, 2, 0].forEach((d, i) => add('keys', 4 + i, root + d, 2));
      } else {
        add('flute', 4, tune + (bar % 2 ? -1 : 2), 1.9);
        add('flute', 6, tune + 1, 1.5);
      }
    } else if (track === 'woods') {
      add('lute', 0, bass, 2.6);
      add('lute', 3, bass + 4, 2.5);
      [1, 4].forEach((i) => add('keys', i, root + 2, 1.4));
      const jig = bar % 2 ? [0, -1, -2, 0, 2] : [0, 2, 1, 3, 2, 1];
      jig.forEach((d, i) =>
        add('flute', i, tune + d + (tune < 3 ? 7 : 0), i === 4 && jig.length === 5 ? 1.6 : 0.88),
      );
    } else if (track === 'crypt') {
      add('strings', 0, -7, 8.4);
      [0, 2, 4].forEach((d) => add('organ', 0, root + d, 8.3));
      if (tune >= 0) add('bell', bar % 2 ? 5 : 2, tune + 14, 6);
    } else {
      const boss = track === 'boss';
      const pattern = boss ? [0, 7, 4, 0, 2, 4, 7, 4] : [0, 4, 2, 4, 7, 4, 2, 4];
      pattern.forEach((d, i) => add('keys', i, root + d, 1.7));
      add('strings', 0, bass, 8);
      add('strings', 0, tune + 7, 7.8);
      for (const i of boss ? [0, 3, 4, 6, 7] : [0, 4, 7]) add('drum', i, bass, 1.8);
      if (boss) add('organ', 0, root, 4);
    }
  }
  return { seconds: 30 / bpm, steps: beats * 16, notes: notes.sort((a, b) => a.step - b.step) };
}

// Attack in seconds, peak gain, then waveform / frequency ratio / relative amplitude.
type PartialTone = [OscillatorType, number, number];
const voices: Record<Voice, [number, number, ...PartialTone[]]> = {
  lute: [0.009, 0.29, ['triangle', 1, 1], ['sine', 2, 0.23]],
  flute: [0.065, 0.16, ['sine', 1, 1], ['triangle', 2, 0.09]],
  keys: [0.005, 0.22, ['triangle', 1, 1], ['triangle', 2, 0.38], ['sine', 3, 0.19]],
  strings: [0.32, 0.17, ['triangle', 0.997, 1], ['sine', 1.003, 0.75]],
  organ: [0.16, 0.105, ['sine', 1, 1], ['sine', 2, 0.48], ['sine', 1.5, 0.34]],
  drum: [0.012, 0.42, ['sine', 1, 1]],
  bell: [0.018, 0.14, ['sine', 1, 1], ['sine', 2.71, 0.32], ['sine', 4.13, 0.14]],
};

function createBus(ac: AudioContext) {
  const master = ac.createGain();
  master.gain.value = 0.18;
  master.connect(ac.destination);
  return { ac, master, decks: 0 };
}
type Bus = ReturnType<typeof createBus>;

function createDeck(bus: Bus, track: Track) {
  const { ac, master } = bus;
  bus.decks++;
  const gain = ac.createGain();
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 2450;
  filter.Q.value = 0.45;
  filter.connect(gain);
  gain.connect(master);
  const start = ac.currentTime;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(1, start + 1.5);
  const score = compose(track);
  const sources = new Map<OscillatorNode, GainNode>();
  let index = 0;
  let loop = start;

  function play(note: Note, time: number) {
    const [attack, volume, ...tones] = voices[note.voice];
    const end = time + score.seconds * note.length;
    const hz = 440 * 2 ** ((note.pitch - 69) / 12);
    for (const [wave, ratio, level] of tones) {
      const osc = ac.createOscillator();
      const amp = ac.createGain();
      osc.type = wave;
      const drum = note.voice === 'drum';
      osc.frequency.setValueAtTime(drum ? 130 : hz * ratio, time);
      if (drum) osc.frequency.exponentialRampToValueAtTime(48, time + 0.15);
      const env = amp.gain;
      env.setValueAtTime(0, time);
      env.linearRampToValueAtTime(volume * level, time + attack);
      if (['flute', 'strings', 'organ'].includes(note.voice)) {
        env.linearRampToValueAtTime(volume * level * 0.78, end - (end - time) * 0.34);
        env.linearRampToValueAtTime(0, end);
      } else env.exponentialRampToValueAtTime(0.00001, end);
      osc.connect(amp);
      amp.connect(filter);
      sources.set(osc, amp);
      osc.onended = () => {
        osc.disconnect();
        amp.disconnect();
        sources.delete(osc);
        if (closed && !sources.size) disconnect();
      };
      osc.start(time);
      osc.stop(end);
    }
  }

  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let disconnected = false;
  function disconnect() {
    if (disconnected) return;
    disconnected = true;
    clearTimeout(releaseTimer);
    if (releasingDecks.delete(deck)) updateVisibilityListeners();
    if (--bus.decks === 0) master.disconnect();
    filter.disconnect();
    gain.disconnect();
  }
  function stop(delay = 0) {
    closed = true;
    if (delay && sources.size) {
      releasingDecks.add(deck);
      releaseTimer = setTimeout(() => stop(), delay * 1000);
    } else delay = 0;
    for (const [osc, amp] of sources) {
      osc.stop(ac.currentTime + delay);
      if (!delay) {
        osc.onended = null;
        osc.disconnect();
        amp.disconnect();
        sources.delete(osc);
      }
    }
    if (!delay) disconnect();
  }
  let until = Infinity;
  function fade(duration: number) {
    const now = ac.currentTime;
    const param = gain.gain;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
    else {
      const value = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(value, now);
    }
    until = now + duration;
    param.linearRampToValueAtTime(0, until);
  }
  function tick() {
    const now = ac.currentTime;
    if (now >= until) return false;
    // Skip missed loops after a stalled main thread instead of replaying them.
    const length = score.steps * score.seconds;
    if (now >= loop + length) {
      loop += Math.floor((now - loop) / length) * length;
      index = 0;
    }
    while (true) {
      const time = loop + score.notes[index].step * score.seconds;
      if (time >= Math.min(now + 0.18, until)) break;
      if (time >= now - 0.03) play(score.notes[index], Math.max(time, now));
      if (++index === score.notes.length) {
        index = 0;
        loop += length;
      }
    }
    return true;
  }
  const deck = { tick, fade, stop };
  return deck;
}

type Deck = ReturnType<typeof createDeck>;
const releasingDecks = new Set<Deck>();
let bus: Bus | undefined;
let current: Deck | undefined;
let fading: Deck | undefined;
let timer: ReturnType<typeof setInterval> | undefined;
let unsubscribe: (() => void) | undefined;
let selected: Track = 'farm';
let hidden = false;

function stopReleases() {
  for (const deck of releasingDecks) deck.stop();
}

function pause(delay = 0) {
  stopReleases();
  clearInterval(timer);
  timer = undefined;
  for (const deck of [current, fading]) {
    if (delay) deck?.fade(delay);
    deck?.stop(delay);
  }
  current = fading = undefined;
  // Let the audio clock finish short releases even if browser timers are frozen.
  bus = undefined;
}

function schedule() {
  if (!getSharedAudioContext()) return pause();
  current?.tick();
  if (fading && !fading.tick()) {
    fading.stop();
    fading = undefined;
  }
}

function start() {
  const ac = getSharedAudioContext();
  if (hidden || !ac || !ac.createBiquadFilter || !ac.createOscillator) return;
  if (bus && bus.ac !== ac) pause();
  if (current) return;
  stopReleases();
  bus ??= createBus(ac);
  current = createDeck(bus, selected);
  schedule();
  timer ??= setInterval(schedule, 50);
}

export function setTrack(track: Track) {
  if (selected === track) return;
  selected = track;
  if (!unsubscribe || hidden) return;
  fading?.stop();
  fading = current;
  fading?.fade(1.5);
  current = undefined;
  start();
}

function visibility(event?: Event) {
  hidden = event?.type === 'pagehide' || document.hidden;
  if (hidden) pause();
  else if (unsubscribe) start();
}

// A muted deck can still be releasing when the page goes into the background.
function updateVisibilityListeners() {
  if (unsubscribe || releasingDecks.size) {
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', visibility);
    window.addEventListener('pageshow', visibility);
  } else {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', visibility);
    window.removeEventListener('pageshow', visibility);
  }
}

export function resetMusic() {
  unsubscribe?.();
  unsubscribe = undefined;
  pause();
  updateVisibilityListeners();
}

export function setMusicEnabled(on: boolean) {
  if (typeof document === 'undefined' || typeof window === 'undefined' || on === !!unsubscribe) return;
  if (on) {
    hidden = document.hidden;
    unsubscribe = onAudioUnlocked(start);
  } else {
    unsubscribe?.();
    unsubscribe = undefined;
    pause(getSharedAudioContext() ? 0.12 : 0);
  }
  updateVisibilityListeners();
}
