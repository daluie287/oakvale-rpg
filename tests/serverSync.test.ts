// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOST_LEVEL } from '../src/engine/boost.ts';
import { level, newPlayer, type Player } from '../src/engine/player.ts';
import { SKILLS, xpForLevel } from '../src/engine/xp.ts';
import { enterGame } from '../src/lib/enterGame.ts';
import { createSaveScheduler } from '../src/lib/saveScheduler.ts';
import { createServerUploader, pickServerPlayer, reconcileUnverified, type ServerSync } from '../src/lib/serverLoad.ts';
import { loadServerBackup } from '../src/lib/storage.ts';

const session = (username = 'daluie') => ({ mode: 'server' as const, username, token: 't', serverUrl: '' });

/** A real server save with progress the blank stand-in must never overwrite. */
function realSave(name = 'daluie', updatedAt = 5_000): Player {
  const p = newPlayer(name, 1000);
  p.gp = 98_765;
  p.xp = { ...p.xp, mining: xpForLevel(40), attack: xpForLevel(9) };
  p.bank = { trout: 50 };
  p.updatedAt = updatedAt;
  return p;
}

/** Wires enterGame's result to the uploader the way Game does (replace → latest). */
function harness(boot: ReturnType<typeof enterGame>, server: { save: unknown; fail?: boolean }) {
  let latest = boot.player;
  const puts: Player[] = [];
  const replaced: { player: Player; adopted: boolean; boosted: boolean }[] = [];
  const getSave = vi.fn(async () => {
    if (server.fail) throw new Error('Server timed out.');
    return { save: server.save };
  });
  const up = createServerUploader({
    sync: boot.sync,
    boostEligible: boot.boostEligible,
    getSave,
    putSave: async (p) => {
      if (server.fail) throw new Error('Server timed out.');
      puts.push(p);
      server.save = JSON.parse(JSON.stringify(p));
    },
    latest: () => latest,
    replace: (p, info) => {
      latest = p;
      replaced.push({ player: p, ...info });
    },
  });
  return { up, puts, replaced, getSave, latest: () => latest };
}

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/');
});

describe('pickServerPlayer', () => {
  it('server save wins when it is at least as new as the backup', () => {
    const r = pickServerPlayer('a', { ok: true, save: realSave('a', 10) }, realSave('a', 9));
    expect(r.sync.state).toBe('synced');
    expect(r.player.gp).toBe(98_765);
  });

  it('a newer device backup is picked and flagged "ahead" (so it is uploaded)', () => {
    const backup = { ...realSave('a', 20), gp: 1 };
    const r = pickServerPlayer('a', { ok: true, save: realSave('a', 10) }, backup);
    expect(r.sync).toEqual({ state: 'ahead', fallback: false, baseUpdatedAt: 20 });
    expect(r.player.gp).toBe(1);
  });

  it('server confirmed no save → new character, safe to upload', () => {
    const r = pickServerPlayer('a', { ok: true, save: null }, null);
    expect(r.sync.state).toBe('synced');
    expect(r.sync.fallback).toBe(false);
  });

  it('fetch failed → backup or blank stand-in, both unverified', () => {
    expect(pickServerPlayer('a', { ok: false }, realSave('a')).sync).toMatchObject({ state: 'unverified', fallback: false });
    expect(pickServerPlayer('a', { ok: false }, null).sync).toMatchObject({ state: 'unverified', fallback: true });
  });
});

describe('reconcileUnverified', () => {
  const sync = (fallback: boolean, baseUpdatedAt = 100): ServerSync => ({ state: 'unverified', fallback, baseUpdatedAt });

  it('a blank stand-in always yields to a real server save', () => {
    const r = reconcileUnverified(sync(true, Date.now()), realSave('a', 5), false);
    expect(r.action).toBe('adopt');
  });
  it('a backup yields only to a newer server save', () => {
    expect(reconcileUnverified(sync(false, 100), realSave('a', 101), false).action).toBe('adopt');
    expect(reconcileUnverified(sync(false, 100), realSave('a', 100), false).action).toBe('upload');
  });
  it('no server save → upload', () => {
    expect(reconcileUnverified(sync(true), null, true).action).toBe('upload');
  });
  it('adopted save gets the boost when the session qualifies', () => {
    const r = reconcileUnverified(sync(true), realSave('a'), true);
    expect(r.action === 'adopt' && r.boosted && r.player.flags?.boost20).toBe(true);
  });
});

describe('boost never uploads a blank fallback over a real server save', () => {
  it('getSave failed + no backup: no boost, no backup written, then the real save is adopted and boosted', async () => {
    const server = { save: realSave() as unknown, fail: true };
    // Login: the GET fails (network / 5xx) and there is no device backup.
    const picked = pickServerPlayer('daluie', { ok: false }, null);
    const boot = enterGame(session(), picked.player, picked.sync);
    expect(boot.boosted).toBe(false); // deferred
    expect(boot.boostEligible).toBe(true);
    expect(loadServerBackup('daluie')).toBeNull(); // the stand-in is not persisted

    const h = harness(boot, server);
    expect(h.up.unverifiedFallback).toBe(true);
    // Still offline: the save rejects (scheduler keeps it dirty) and uploads nothing.
    await expect(h.up.save({ keepalive: false })).rejects.toThrow();
    expect(h.puts).toHaveLength(0);
    expect(h.up.pending).toBe(true);

    // Server back: the real save is loaded instead of being overwritten, with the boost applied.
    server.fail = false;
    await h.up.save({ keepalive: false });
    expect(h.puts).toHaveLength(0);
    expect(h.replaced).toHaveLength(1);
    expect(h.replaced[0]).toMatchObject({ adopted: true, boosted: true });
    const p = h.latest();
    expect(p.gp).toBe(98_765);
    expect(p.bank).toEqual({ trout: 50 });
    expect(level(p, 'mining')).toBe(40);
    for (const s of SKILLS) expect(level(p, s), s).toBeGreaterThanOrEqual(BOOST_LEVEL);
    expect(h.up.pending).toBe(false);

    // The follow-up save (Game marks the replacement dirty) uploads the boosted real save.
    await h.up.save({ keepalive: false });
    expect(h.puts).toHaveLength(1);
    expect(h.puts[0].gp).toBe(98_765);
    expect(h.puts[0].flags?.boost20).toBe(true);
  });

  it('getSave failed + server really has no save: boost the new character and upload it', async () => {
    const server = { save: null as unknown, fail: false };
    const picked = pickServerPlayer('daluie', { ok: false }, null);
    const h = harness(enterGame(session(), picked.player, picked.sync), server);
    await h.up.save({ keepalive: false });
    expect(h.replaced).toEqual([expect.objectContaining({ adopted: false, boosted: true })]);
    expect(h.puts).toHaveLength(1);
    expect(h.puts[0].flags?.boost20).toBe(true);
  });

  it('server confirmed no save at login: boost applies right away and uploads directly', async () => {
    const picked = pickServerPlayer('daluie', { ok: true, save: null }, null);
    const boot = enterGame(session(), picked.player, picked.sync);
    expect(boot.boosted).toBe(true);
    const h = harness(boot, { save: null });
    await h.up.save({ keepalive: false });
    expect(h.getSave).not.toHaveBeenCalled();
    expect(h.puts[0].flags?.boost20).toBe(true);
  });

  it('non-boost accounts with an unverified stand-in also adopt the real save instead of overwriting it', async () => {
    const server = { save: realSave('bob') as unknown };
    const picked = pickServerPlayer('bob', { ok: false }, null);
    const boot = enterGame(session('bob'), picked.player, picked.sync);
    const h = harness(boot, server);
    await h.up.save({ keepalive: false });
    expect(h.puts).toHaveLength(0);
    expect(h.replaced[0]).toMatchObject({ adopted: true, boosted: false });
    expect(h.latest().flags?.boost20).toBeUndefined();
  });
});

describe('an unsynced boost does not stay local forever', () => {
  it('after a failed upload + reload, the boosted backup is "ahead" and is uploaded on mount', async () => {
    // Session 1: boost applied, backup written, upload fails.
    const first = pickServerPlayer('daluie', { ok: true, save: realSave() }, null);
    const boot1 = enterGame(session(), first.player, first.sync);
    expect(boot1.boosted).toBe(true);
    const server = { save: realSave() as unknown, fail: true };
    await expect(harness(boot1, server).up.save({ keepalive: false })).rejects.toThrow();

    // Session 2 (reload): backup already has flags.boost20, so enterGame does not re-boost...
    server.fail = false;
    const second = pickServerPlayer('daluie', { ok: true, save: server.save }, loadServerBackup('daluie'));
    expect(second.sync.state).toBe('ahead');
    const boot2 = enterGame(session(), second.player, second.sync);
    expect(boot2.boosted).toBe(false);
    // ...but Game marks "ahead" saves dirty on mount, so the scheduler uploads it without any change.
    const h = harness(boot2, server);
    vi.useFakeTimers();
    try {
      const sched = createSaveScheduler({ save: (o) => h.up.save(o), debounceMs: 10, maxWaitMs: 20 });
      if (boot2.boosted || (boot2.sync && boot2.sync.state !== 'synced')) sched.markDirty();
      await vi.advanceTimersByTimeAsync(50);
      expect(sched.dirty).toBe(false);
      sched.dispose();
    } finally {
      vi.useRealTimers();
    }
    expect(h.puts).toHaveLength(1);
    expect(h.puts[0].flags?.boost20).toBe(true);
    expect(h.puts[0].gp).toBe(98_765);
  });
});
