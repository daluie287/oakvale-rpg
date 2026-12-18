import { applyBoost, type BoostLevel } from '../engine/boost.ts';
import { newPlayer, sanitizePlayer, type Player } from '../engine/player.ts';

/**
 * How the player picked at login relates to the server save:
 * - `synced`: it is the server save (or the server confirmed there is none).
 * - `ahead`: the device backup is newer than the server save — upload it on entering the game.
 * - `unverified`: the server save could not be fetched; the player is the device backup or, with
 *   no backup, a blank `fallback`. Before the first upload the client re-fetches the server save
 *   (`reconcileUnverified`) so it never overwrites real progress.
 */
export type ServerSync = {
  state: 'synced' | 'ahead' | 'unverified';
  /** The picked player is a blank character created only because nothing could be loaded. */
  fallback: boolean;
  /** updatedAt of the picked player before any boost (used to compare with the server later). */
  baseUpdatedAt: number;
};

export type ServerFetch = { ok: true; save: unknown } | { ok: false };

/** Pick the player to play from the server fetch result and the device backup. */
export function pickServerPlayer(username: string, fetched: ServerFetch, backup: Player | null): { player: Player; sync: ServerSync } {
  const done = (player: Player, state: ServerSync['state'], fallback = false) => ({
    player,
    sync: { state, fallback, baseUpdatedAt: player.updatedAt },
  });
  if (!fetched.ok) return backup ? done(backup, 'unverified') : done(newPlayer(username), 'unverified', true);
  const remote = sanitizePlayer(fetched.save);
  if (remote && (!backup || remote.updatedAt >= backup.updatedAt)) return done(remote, 'synced');
  if (backup) return done(backup, 'ahead');
  // The server confirmed there is no save: a new character is safe to upload.
  return done(newPlayer(username), 'synced');
}

/**
 * Decide what to do before the first upload of an `unverified` session, given the server save
 * fetched now. Returns `adopt` (switch to the server save — boosted if this session qualified for
 * the boost) when the server holds real progress the local copy would overwrite: always for a blank
 * fallback, otherwise when the server save is newer than the backup we loaded. Else `upload`.
 */
export function reconcileUnverified(sync: ServerSync, remoteRaw: unknown, boostLevel: BoostLevel):
  { action: 'upload' } | { action: 'adopt'; player: Player; boosted: boolean } {
  const remote = sanitizePlayer(remoteRaw);
  if (!remote) return { action: 'upload' };
  if (!sync.fallback && remote.updatedAt <= sync.baseUpdatedAt) return { action: 'upload' };
  if (!boostLevel) return { action: 'adopt', player: remote, boosted: false };
  const r = applyBoost(remote, boostLevel);
  return { action: 'adopt', player: r.player, boosted: r.applied };
}

export interface ServerUploaderOptions {
  sync: ServerSync | undefined;
  boostLevel: BoostLevel;
  getSave: () => Promise<{ save: unknown }>;
  putSave: (p: Player, opts: { keepalive: boolean }) => Promise<unknown>;
  /** The current in-game player. */
  latest: () => Player;
  /** Replace the in-game player (adopted server save, or the deferred boost). */
  replace: (p: Player, info: { adopted: boolean; boosted: boolean }) => void;
}

/**
 * The scheduler's `save` for server mode. For an `unverified` session, the first save re-fetches
 * the server save and reconciles (adopting it instead of overwriting it, or applying the deferred
 * boost) before anything is uploaded; a failed fetch rejects so the scheduler retries later.
 */
export function createServerUploader(o: ServerUploaderOptions) {
  let pending = o.sync?.state === 'unverified' ? o.sync : null;
  const uploader = {
    /** Still waiting to reconcile with the server (local copy must not be treated as authoritative). */
    get pending() {
      return pending !== null;
    },
    /** True while the in-game player is a blank stand-in that must not be persisted as a backup. */
    get unverifiedFallback() {
      return !!pending?.fallback;
    },
    async save({ keepalive }: { keepalive: boolean }) {
      if (pending) {
        const r = reconcileUnverified(pending, (await o.getSave()).save, o.boostLevel);
        pending = null;
        if (r.action === 'adopt') {
          // The replaced player is marked dirty by the caller and uploaded by the next save.
          o.replace(r.player, { adopted: true, boosted: r.boosted });
          return;
        }
        if (o.boostLevel) {
          const b = applyBoost(o.latest(), o.boostLevel);
          if (b.applied) o.replace(b.player, { adopted: false, boosted: true });
        }
      }
      await o.putSave(o.latest(), { keepalive });
    },
  };
  return uploader;
}
