/**
 * Slayer save data (kept dependency-light so `player.ts` — loaded by the server through Node
 * type-stripping — can sanitize it without pulling in the Slayer rules in `slayer.ts`).
 */
import { MAX_SAFE_QUANTITY } from './inventory.ts';
import { MONSTERS } from './monsters.ts';

export interface SlayerTask {
  monsterId: string;
  /** Kills required. */
  target: number;
  killed: number;
  rewardGp: number;
  /** Bonus combat XP granted on completion. */
  rewardXp: number;
  rewardPoints: number;
}

export interface SlayerState {
  active: SlayerTask | null;
  points: number;
  /** Consecutive completed tasks (raises the points reward). */
  streak: number;
  completed: number;
  /** Rare Drop Charm bought: +25% rare drop chance in combat & mining. */
  unlockedCharm?: boolean;
}

export const SLAYER_MIN_KILLS = 6;
export const SLAYER_MAX_KILLS = 14;

/** Task pools by the player's combat level (highest bracket they reach wins). */
export const SLAYER_BRACKETS: { minCombat: number; zone: string; monsters: string[] }[] = [
  { minCombat: 32, zone: 'Ashen Peak', monsters: ['lesser_demon'] },
  { minCombat: 20, zone: 'Barrows Crypt', monsters: ['skeleton', 'dark_wizard'] },
  { minCombat: 10, zone: 'Goblin Woods', monsters: ['goblin', 'goblin_raider'] },
  { minCombat: 0, zone: 'Oakvale Farm', monsters: ['chicken', 'giant_rat', 'cow'] },
];

/** Every monster Master Thorne can assign. */
export const SLAYER_MONSTERS: readonly string[] = SLAYER_BRACKETS.flatMap((b) => b.monsters);

/** Points for finishing a task with `streak` tasks already completed in a row. */
export function slayerPointsFor(streak: number): number {
  return 10 + Math.min(streak * 2, 20);
}

/** A task's rewards — a pure function of the monster, kill count and current streak. */
export function slayerTaskRewards(monsterId: string, target: number, streak: number): Pick<SlayerTask, 'rewardGp' | 'rewardXp' | 'rewardPoints'> {
  const m = MONSTERS[monsterId];
  return {
    rewardGp: target * (m.gp[1] + m.level * 5),
    rewardXp: target * m.hp * 3,
    rewardPoints: slayerPointsFor(streak),
  };
}

export function defaultSlayerState(): SlayerState {
  return { active: null, points: 0, streak: 0, completed: 0 };
}

const whole = (v: unknown, max = MAX_SAFE_QUANTITY) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(max, Math.floor(v)) : 0;

/** Repair Slayer data from an untrusted save (missing on v1–v3 saves → fresh state). */
export function sanitizeSlayer(raw: unknown): SlayerState {
  const out = defaultSlayerState();
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  out.points = whole(r.points);
  out.streak = whole(r.streak);
  out.completed = whole(r.completed);
  if (r.unlockedCharm === true) out.unlockedCharm = true;
  const a = r.active as Record<string, unknown> | null | undefined;
  if (
    a && typeof a === 'object' && typeof a.monsterId === 'string' &&
    Object.hasOwn(MONSTERS, a.monsterId) && SLAYER_MONSTERS.includes(a.monsterId)
  ) {
    const raw = whole(a.target, SLAYER_MAX_KILLS);
    if (raw > 0) {
      // Never trust saved reward numbers: clamp the size to what Thorne assigns and recompute them.
      const target = Math.max(SLAYER_MIN_KILLS, raw);
      out.active = {
        monsterId: a.monsterId,
        target,
        killed: Math.min(target - 1, whole(a.killed, target)),
        ...slayerTaskRewards(a.monsterId, target, out.streak),
      };
    }
  }
  return out;
}
