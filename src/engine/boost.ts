import { maxHp, type Player } from './player.ts';
import { SKILLS, xpForLevel } from './xp.ts';

/** Level every skill is raised to (at least) by the one-time account boost. */
export const BOOST_LEVEL = 20;
/** Accounts that receive the boost automatically on load (compared trimmed + case-insensitively). */
export const BOOST_ACCOUNTS: readonly string[] = ['daluie'];
/** URL query param that requests the boost for any account: `?boost=20`. */
export const BOOST_PARAM = 'boost';

const normName = (name: string) => name.trim().toLowerCase();

export function isBoostAccount(name: string): boolean {
  return BOOST_ACCOUNTS.includes(normName(name));
}

/** True when the query string (e.g. `location.search`) asks for the Level 20 boost. */
export function boostRequested(search: string): boolean {
  try {
    return new URLSearchParams(search).get(BOOST_PARAM)?.trim() === String(BOOST_LEVEL);
  } catch {
    return false;
  }
}

/**
 * One-time boost: raises every skill to at least BOOST_LEVEL (never lowers one), refills HP and
 * sets `flags.boost20`. GP, inventory, bank and equipment are untouched. Returns the same object
 * (applied: false) when the flag is already set, so calling it on every load is safe.
 */
export function applyLevelBoost(p: Player): { player: Player; applied: boolean } {
  if (p.flags?.boost20) return { player: p, applied: false };
  const floor = xpForLevel(BOOST_LEVEL);
  const xp = { ...p.xp };
  for (const s of SKILLS) xp[s] = Math.max(xp[s] ?? 0, floor);
  const boosted: Player = { ...p, xp, flags: { ...p.flags, boost20: true } };
  boosted.hp = maxHp(boosted);
  return { player: boosted, applied: true };
}

/**
 * Apply the boost if this account qualifies: the named boost accounts always, any account when
 * `search` contains `?boost=20`. Guarded by the persisted flag, so it runs at most once per save.
 */
export function maybeBoost(p: Player, username: string, search = ''): { player: Player; applied: boolean } {
  if (!isBoostAccount(username) && !boostRequested(search)) return { player: p, applied: false };
  return applyLevelBoost(p);
}

/** `search` with the boost param removed (for history.replaceState); '' when nothing is left. */
export function stripBoostParam(search: string): string {
  const q = new URLSearchParams(search);
  q.delete(BOOST_PARAM);
  const s = q.toString();
  return s ? `?${s}` : '';
}
