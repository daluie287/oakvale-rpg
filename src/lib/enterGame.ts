import { boostRequested, boostLevelFor, applyBoost, type BoostLevel, stripBoostParam } from '../engine/boost.ts';
import type { Player } from '../engine/player.ts';
import type { ServerSync } from './serverLoad.ts';
import { localSave, saveGuest, saveServerBackup, type Session } from './storage.ts';

export type GameBoot = {
  status: 'game';
  session: Session;
  player: Player;
  /** The boost was applied to `player` on entering. */
  boosted: boolean;
  /** Preserve the boost level until an unverified server save is reconciled. */
  boostLevel: BoostLevel;
  /** Server mode only: how `player` relates to the server save (see `ServerSync`). */
  sync?: ServerSync;
};

/**
 * Apply the account or URL boost and persist the result immediately. Server mode also
 * marks it dirty so the normal save scheduler uploads it.
 *
 * When the server save could not be fetched (`sync.state === 'unverified'`) the boost is deferred:
 * Game re-fetches the server save before its first upload and applies the boost to whichever save
 * wins (`reconcileUnverified`), so a blank stand-in is never boosted, backed up or uploaded.
 */
export function enterGame(session: Session, loaded: Player, sync?: ServerSync): GameBoot {
  const search = typeof location === 'undefined' ? '' : location.search;
  const requested = boostRequested(search);
  const boostLevel = boostLevelFor(session.username, search);
  if (requested) {
    // The param is consumed by the first account that enters the game.
    try {
      history.replaceState(history.state, '', `${location.pathname}${stripBoostParam(search)}${location.hash}`);
    } catch {
      /* ignore (sandboxed iframes) */
    }
  }
  const base = { status: 'game' as const, session, boostLevel, sync };
  if (session.mode === 'server' && sync?.state === 'unverified') return { ...base, player: loaded, boosted: false };
  const { player: boostedPlayer, applied } = applyBoost(loaded, boostLevel);
  if (!applied) return { ...base, player: loaded, boosted: false };
  const player = { ...boostedPlayer, updatedAt: Date.now() };
  if (session.mode === 'server') saveServerBackup(session.username, player);
  else if (session.guest) saveGuest(player);
  else localSave(session.username, player);
  return { ...base, player, boosted: true };
}
