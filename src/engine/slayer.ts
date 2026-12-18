/**
 * Slayer (Master Thorne): level-appropriate kill tasks, streak-scaled Slayer Points and a reward shop.
 * Pure: inputs → new Player (+ result info); randomness is injected.
 */
import { addGp, storeItem, type ActionResult } from './economy.ts';
import { getItem } from './items.ts';
import { getMonster } from './monsters.ts';
import { grantXp, level, MAX_XP, playerCombatLevel, type Player } from './player.ts';
import { randInt, type Rng } from './rng.ts';
import { defaultSlayerState, SLAYER_BRACKETS, SLAYER_MAX_KILLS, SLAYER_MIN_KILLS, slayerTaskRewards, type SlayerState, type SlayerTask } from './slayerState.ts';
import { SKILLS, type SkillId } from './xp.ts';

export {
  defaultSlayerState, sanitizeSlayer, SLAYER_BRACKETS, SLAYER_MAX_KILLS, SLAYER_MIN_KILLS, SLAYER_MONSTERS, slayerPointsFor, slayerTaskRewards,
  type SlayerState, type SlayerTask,
} from './slayerState.ts';

/** Monsters Master Thorne may assign at this combat level. */
export function slayerPool(combat: number): string[] {
  return (SLAYER_BRACKETS.find((b) => combat >= b.minCombat) ?? SLAYER_BRACKETS[SLAYER_BRACKETS.length - 1]).monsters;
}

const slayerOf = (p: Player): SlayerState => p.slayer ?? defaultSlayerState();

export interface SlayerAssignResult extends ActionResult {
  task: SlayerTask | null;
}

/** Ask Master Thorne for a new task (one at a time). */
export function assignSlayerTask(p: Player, rng: Rng): SlayerAssignResult {
  const slayer = slayerOf(p);
  if (slayer.active) {
    const m = getMonster(slayer.active.monsterId);
    return { player: p, ok: false, task: null, message: `Finish your current task first: ${slayer.active.target - slayer.active.killed} more ${m.name}.` };
  }
  const pool = slayerPool(playerCombatLevel(p));
  const monsterId = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
  const m = getMonster(monsterId);
  const target = randInt(rng, SLAYER_MIN_KILLS, SLAYER_MAX_KILLS);
  const task: SlayerTask = { monsterId, target, killed: 0, ...slayerTaskRewards(monsterId, target, slayer.streak) };
  return {
    player: { ...p, slayer: { ...slayer, active: task } },
    ok: true,
    task,
    message: `Master Thorne assigns you ${target} ${m.name}${target === 1 ? '' : 's'}.`,
  };
}

/** The skill that receives Slayer bonus combat XP: Ranged with a bow, else the melee style's skill. */
export function slayerXpSkill(p: Player): SkillId {
  const w = p.equipment.weapon;
  if (w && getItem(w).weaponStyle === 'ranged') return 'ranged';
  return p.combatStyle === 'aggressive' ? 'strength' : p.combatStyle === 'defensive' ? 'defence' : 'attack';
}

export interface SlayerKillResult {
  player: Player;
  /** The kill counted toward the active task. */
  progressed: boolean;
  /** The task that was just completed (rewards granted), else null. */
  completed: SlayerTask | null;
  xp: { skill: SkillId; amount: number }[];
  levelUps: { skill: SkillId; level: number }[];
}

/** Count a kill toward the active task; completing it grants XP, GP and Slayer Points. */
export function recordSlayerKill(p: Player, monsterId: string): SlayerKillResult {
  const slayer = slayerOf(p);
  const task = slayer.active;
  const none: SlayerKillResult = { player: p, progressed: false, completed: null, xp: [], levelUps: [] };
  if (!task || task.monsterId !== monsterId) return none;
  const killed = task.killed + 1;
  if (killed < task.target) {
    return { ...none, player: { ...p, slayer: { ...slayer, active: { ...task, killed } } }, progressed: true };
  }
  let player: Player = {
    ...p,
    slayer: {
      ...slayer,
      active: null,
      points: slayer.points + task.rewardPoints,
      streak: slayer.streak + 1,
      completed: slayer.completed + 1,
    },
  };
  player = addGp(player, task.rewardGp);
  const xp: SlayerKillResult['xp'] = [];
  const levelUps: SlayerKillResult['levelUps'] = [];
  const grants: [SkillId, number][] = [[slayerXpSkill(p), task.rewardXp], ['hitpoints', Math.round(task.rewardXp / 3)]];
  for (const [skill, amount] of grants) {
    const r = grantXp(player, skill, amount);
    player = r.player;
    xp.push({ skill, amount });
    if (r.levelUp) levelUps.push({ skill, level: r.levelUp });
  }
  return { player, progressed: true, completed: { ...task, killed }, xp, levelUps };
}

/** Slayer task monster currently assigned (or null). */
export function isOnTask(p: Player, monsterId: string): boolean {
  return p.slayer?.active?.monsterId === monsterId;
}

// ---------------------------------------------------------------- reward shop

export type SlayerRewardId = 'slayer_helm' | 'xp_lamp' | 'rare_drop_charm';

export interface SlayerReward {
  id: SlayerRewardId;
  name: string;
  cost: number;
  desc: string;
}

export const XP_LAMP_XP = 1500;

export const SLAYER_SHOP: readonly SlayerReward[] = [
  { id: 'slayer_helm', name: 'Slayer Helm', cost: 35, desc: '+15% accuracy & damage against your Slayer task. Requires Defence 20.' },
  { id: 'xp_lamp', name: 'Antique XP Lamp', cost: 20, desc: `Grants ${XP_LAMP_XP.toLocaleString('en-US')} XP to your lowest skill (or one you choose).` },
  { id: 'rare_drop_charm', name: 'Rare Drop Charm', cost: 40, desc: '+25% rare drop chance in combat and mining. Permanent.' },
];

/** The lowest-XP skill (first in SKILLS order on ties). */
export function lowestSkill(p: Player): SkillId {
  let best: SkillId = SKILLS[0];
  for (const s of SKILLS) if (p.xp[s] < p.xp[best]) best = s;
  return best;
}

export interface SlayerBuyResult extends ActionResult {
  levelUp?: { skill: SkillId; level: number } | null;
}

/** Spend Slayer Points. Points are only deducted if the reward is actually delivered. */
export function buySlayerReward(p: Player, id: string, skill?: SkillId): SlayerBuyResult {
  const reward = SLAYER_SHOP.find((r) => r.id === id);
  const slayer = slayerOf(p);
  if (!reward) return { player: p, ok: false, message: 'Master Thorne doesn\u2019t offer that.' };
  if (slayer.points < reward.cost) return { player: p, ok: false, message: `You need ${reward.cost} Slayer Points.` };
  const paid = { ...slayer, points: slayer.points - reward.cost };
  if (reward.id === 'slayer_helm') {
    const stored = storeItem(p, 'slayer_helm');
    if (!stored) return { player: p, ok: false, message: 'Make room in your bag or bank first.' };
    return { player: { ...stored, slayer: paid }, ok: true, message: 'You receive a Slayer Helm.' };
  }
  if (reward.id === 'rare_drop_charm') {
    if (slayer.unlockedCharm) return { player: p, ok: false, message: 'You already own the Rare Drop Charm.' };
    return { player: { ...p, slayer: { ...paid, unlockedCharm: true } }, ok: true, message: 'The Rare Drop Charm hums with luck: +25% rare drops!' };
  }
  const target = skill && (SKILLS as readonly string[]).includes(skill) ? skill : lowestSkill(p);
  // The lamp is all-or-nothing: never charge full price for a partial grant near the XP cap.
  if (MAX_XP - p.xp[target] < XP_LAMP_XP) return { player: p, ok: false, message: 'That skill can\u2019t gain the lamp\u2019s full XP.' };
  const before = level(p, target);
  const r = grantXp({ ...p, slayer: paid }, target, XP_LAMP_XP);
  const after = level(r.player, target);
  return {
    player: r.player,
    ok: true,
    message: `The lamp grants you ${XP_LAMP_XP.toLocaleString('en-US')} ${target[0].toUpperCase()}${target.slice(1)} XP.`,
    levelUp: after > before ? { skill: target, level: after } : null,
  };
}
