// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Hud from '../src/components/Hud.tsx';
import { newPlayer } from '../src/engine/player.ts';
import { compose, resetMusic, setMusicEnabled, setTrack } from '../src/lib/music.ts';
import {
  getSharedAudioContext,
  MASTER_VOLUME,
  playLevelUp,
  installAudioUnlock,
  resetAudioForTests,
  setSoundEnabled,
} from '../src/lib/sound.ts';
import { loadSettings, saveSettings } from '../src/lib/storage.ts';

function param() {
  return {
    value: 0,
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  };
}
function node() {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: param(),
    frequency: param(),
    Q: param(),
    start: vi.fn(),
    stop: vi.fn(),
    onended: () => {},
  };
}
const gains: ReturnType<typeof node>[] = [];
const sources: ReturnType<typeof node>[] = [];
class Context extends EventTarget {
  state = 'running';
  get currentTime() {
    return Date.now() / 1000;
  }
  createGain() {
    const n = node();
    gains.push(n);
    return n;
  }
  createOscillator() {
    const n = node();
    sources.push(n);
    return n;
  }
  createBiquadFilter = node;
  createBufferSource = node;
  createBuffer() {
    return {};
  }
  async resume() {
    this.state = 'running';
    this.dispatchEvent(new Event('statechange'));
  }
}
let off: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.stubGlobal('AudioContext', Context);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  gains.length = sources.length = 0;
  setTrack('farm');
  off = installAudioUnlock();
  setSoundEnabled(false);
  setMusicEnabled(true);
});
afterEach(() => {
  resetMusic();
  off();
  resetAudioForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});
function tap() {
  window.dispatchEvent(new Event('touchend'));
}

it('writes five distinct sixteen-bar scores', () => {
  const tracks = ['farm', 'woods', 'crypt', 'peak', 'boss'] as const;
  const melodies = tracks.map((id) => {
    const score = compose(id);
    expect(score.steps).toBe(16 * (id === 'woods' ? 6 : 8));
    expect(score.notes.at(-1)!.step).toBeLessThan(score.steps);
    return score.notes.map((n) => n.pitch).join(',');
  });
  expect(new Set(melodies).size).toBe(5);
});

it('unlocks and recovers the same context with SFX muted', () => {
  expect(getSharedAudioContext()).toBeNull();
  tap();
  const ac = getSharedAudioContext() as unknown as Context;
  expect(sources.length).toBeGreaterThan(0);
  ac.state = 'interrupted';
  ac.dispatchEvent(new Event('statechange'));
  vi.advanceTimersByTime(100);
  expect(vi.getTimerCount()).toBe(0);
  tap();
  expect(getSharedAudioContext()).toBe(ac);
  expect(vi.getTimerCount()).toBe(1);
});

it('crossfades for 1.5 seconds and bounds rapid switches to two decks', () => {
  tap();
  const farm = gains[2];
  const next = gains.length;
  setTrack('woods');
  expect(farm.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 1.5);
  expect(gains[next].gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 1.5);
  vi.advanceTimersByTime(1499);
  expect(farm.disconnect).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(farm.disconnect).toHaveBeenCalled();
  setTrack('crypt');
  setTrack('peak');
  expect(gains[next].disconnect).toHaveBeenCalled();
  setTrack('boss');
  expect(vi.getTimerCount()).toBe(1);
  expect(
    gains.filter(
      (n) => n.gain.linearRampToValueAtTime.mock.calls.some(([v]) => v === 1) && !n.disconnect.mock.calls.length,
    ),
  ).toHaveLength(2);
});

it('releases all oscillators on mute and immediately restarts', () => {
  tap();
  setTrack('boss');
  setMusicEnabled(false);
  expect(vi.getTimerCount()).toBe(2);
  for (const osc of sources) {
    expect(osc.stop).toHaveBeenLastCalledWith(0.12);
    osc.onended();
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(gains[1].disconnect).toHaveBeenCalled();
  const count = sources.length;
  setMusicEnabled(true);
  expect(sources.length).toBeGreaterThan(count);
});

it('stops when hidden or cached and resumes only when visible', () => {
  tap();
  for (const hidden of [true, false]) {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(hidden ? 0 : 1);
  }
  window.dispatchEvent(new Event('pagehide'));
  expect(vi.getTimerCount()).toBe(0);
  window.dispatchEvent(new Event('pageshow'));
  expect(vi.getTimerCount()).toBe(1);
});

it('migrates music independently of persisted sound', () => {
  localStorage.setItem('oakvale.settings.v1', '{"sound":false}');
  expect(loadSettings()).toMatchObject({ sound: false, music: true });
  saveSettings({ ...loadSettings(), music: false, sound: true });
  expect(loadSettings()).toMatchObject({ sound: true, music: false });
});

it('renders separate HUD buttons and pressed states', () => {
  const div = document.createElement('div');
  div.innerHTML = renderToStaticMarkup(
    createElement(Hud, {
      player: newPlayer('Bard'),
      sync: 'local',
      serverMode: false,
      use3D: true,
      onToggle3D: vi.fn(),
      onSettings: vi.fn(),
      music: true,
      sound: false,
      onToggleMusic: vi.fn(),
      onToggleSound: vi.fn(),
    }),
  );
  expect(div.querySelector('[aria-label^="Music on"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(div.querySelector('[aria-label^="Sound off"]')?.getAttribute('aria-pressed')).toBe('false');
});

it('mutes scheduled SFX independently while music keeps playing', () => {
  tap();
  const master = gains[0].gain;
  expect(master.value).toBe(0);
  setSoundEnabled(true);
  expect(master.setValueAtTime).toHaveBeenLastCalledWith(MASTER_VOLUME, 0);
  expect(playLevelUp()).toBe(true);
  const ramp = vi.fn();
  Object.assign(master, { setTargetAtTime: ramp });
  vi.advanceTimersByTime(20);
  setSoundEnabled(false);
  expect(ramp).toHaveBeenCalledWith(0, 0.02, 0.005);
  expect(getSharedAudioContext()).toBeTruthy();
  expect(gains[1].disconnect).not.toHaveBeenCalled();
});

it('cuts off both releasing decks before restarting after 20ms', () => {
  tap();
  setTrack('boss');
  const old = sources.slice();
  const nodes = gains.slice(1);
  setMusicEnabled(false);
  vi.advanceTimersByTime(20);
  setMusicEnabled(true);
  for (const osc of old) {
    expect(osc.stop).toHaveBeenLastCalledWith(0.02);
    expect(osc.disconnect).toHaveBeenCalledOnce();
  }
  for (const n of nodes) expect(n.disconnect).toHaveBeenCalledOnce();
  expect(sources.length).toBeGreaterThan(old.length);
  expect(vi.getTimerCount()).toBe(1);
  expect(gains.filter(n => !n.disconnect.mock.calls.length &&
    n.gain.linearRampToValueAtTime.mock.calls.some(([v]) => v === 1))).toHaveLength(1);
});

it.each(['pagehide', 'reset', 'timeout'])('cleans up muted decks on %s', (trigger) => {
  tap();
  setMusicEnabled(false);
  if (trigger === 'pagehide') window.dispatchEvent(new Event('pagehide'));
  else if (trigger === 'reset') resetMusic();
  else vi.advanceTimersByTime(120);
  expect(gains[1].disconnect).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
