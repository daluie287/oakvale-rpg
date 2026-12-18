import { storeItem } from './economy.ts';
import { EQUIP_SLOTS } from './items.ts';
import { maxMana, maxHp, type Player } from './player.ts';
import { SKILLS, xpForLevel } from './xp.ts';

/** Level every skill is raised to (at least) by the one-time account boost. */
export const BOOST40_LEVEL = 40;
export const BOOST_LEVEL = 20;
/** Accounts that receive the boost automatically on load (compared trimmed + case-insensitively). */
export const BOOST_ACCOUNTS: readonly string[] = ['daluie'];
/** URL query param that requests the boost for any account at level 20 or 40. */
export const BOOST_PARAM = 'boost';

const normName = (name: string) => name.trim().toLowerCase();

export function isBoostAccount(name: string): boolean {
  return BOOST_ACCOUNTS.includes(normName(name));
}

export type BoostLevel = 20 | 40 | false;

export function requestedLevel(search: string): BoostLevel {
  const value = new URLSearchParams(search).get(BOOST_PARAM)?.trim();
  return value === '40' ? BOOST40_LEVEL : value === '20' ? BOOST_LEVEL : false;
}

export function boostRequested(search: string): boolean {
  return !!requestedLevel(search);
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
  boosted.mana = maxMana(boosted);
  return { player: boosted, applied: true };
}

export function applyLevel40Boost(p: Player) {
  const unchanged = { player: p, applied: false };
  if (p.flags?.boost40) return unchanged;
  const xp = { ...p.xp };
  for (const skill of SKILLS) xp[skill] = Math.max(xp[skill], xpForLevel(BOOST40_LEVEL));
  const equipment = { ...p.equipment };
  let player = { ...p, xp, equipment };
  for (const slot of EQUIP_SLOTS) {
    const old = equipment[slot];
    const rune = 'rune_' + slot;
    if (old && old !== rune) {
      const stored = storeItem(player, old);
      if (!stored) return unchanged;
      player = stored;
    }
    equipment[slot] = rune;
  }
  if (!player.bank.runic_staff && !player.inventory.some(s => s?.id === 'runic_staff')) {
    const stored = storeItem(player, 'runic_staff');
    if (!stored) return unchanged;
    player = stored;
  }
  return {
    player: { ...player, hp: maxHp(player), mana: maxMana(player), flags: { ...p.flags, boost40: true } },
    applied: true,
  };
}

export function boostLevelFor(username: string, search: string): BoostLevel {
  return isBoostAccount(username) ? BOOST40_LEVEL : requestedLevel(search);
}

export function applyBoost(p: Player, level: BoostLevel) {
  if (level === BOOST40_LEVEL) return applyLevel40Boost(p);
  return level ? applyLevelBoost(p) : { player: p, applied: false };
}

export function maybeBoost(p: Player, username: string, search = '') {
  return applyBoost(p, boostLevelFor(username, search));
}

/** `search` with the boost param removed (for history.replaceState); '' when nothing is left. */
export function stripBoostParam(search: string): string {
  const q = new URLSearchParams(search);
  q.delete(BOOST_PARAM);
  const s = q.toString();
  return s ? `?${s}` : '';
}
