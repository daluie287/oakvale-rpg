export const SKILLS = ['attack', 'strength', 'defence', 'hitpoints', 'woodcutting', 'fishing', 'cooking', 'mining', 'magic', 'smithing', 'ranged'] as const;
export type SkillId = (typeof SKILLS)[number];
export const COMBAT_SKILLS: SkillId[] = ['attack', 'strength', 'defence', 'hitpoints', 'magic', 'ranged'];

export const SKILL_NAMES: Record<SkillId, string> = {
  attack: 'Attack',
  strength: 'Strength',
  defence: 'Defence',
  hitpoints: 'Hitpoints',
  woodcutting: 'Woodcutting',
  fishing: 'Fishing',
  cooking: 'Cooking',
  mining: 'Mining',
  magic: 'Magic',
  smithing: 'Smithing',
  ranged: 'Ranged',
};

export const SKILL_SHORT: Record<SkillId, string> = {
  attack: 'Atk',
  strength: 'Str',
  defence: 'Def',
  hitpoints: 'HP',
  woodcutting: 'WC',
  fishing: 'Fish',
  cooking: 'Cook',
  mining: 'Mine',
  magic: 'Mag',
  smithing: 'Smith',
  ranged: 'Rng',
};

export const MAX_LEVEL = 99;
/** The classic curve, divided by this factor so mobile sessions feel ~3x snappier. */
export const XP_SPEEDUP = 3;

/** Cumulative XP table: XP_TABLE[level] = xp needed to reach that level. */
export const XP_TABLE: number[] = (() => {
  const table = [0, 0];
  let points = 0;
  for (let lvl = 1; lvl < MAX_LEVEL; lvl++) {
    points += Math.floor(lvl + 300 * Math.pow(2, lvl / 7));
    table.push(Math.floor(points / 4 / XP_SPEEDUP));
  }
  return table;
})();

export function xpForLevel(level: number): number {
  const l = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
  return XP_TABLE[l];
}

export function levelForXp(xp: number): number {
  let lvl = 1;
  while (lvl < MAX_LEVEL && xp >= XP_TABLE[lvl + 1]) lvl++;
  return lvl;
}

/** Progress (0..1) toward next level. */
export function levelProgress(xp: number): number {
  const lvl = levelForXp(xp);
  if (lvl >= MAX_LEVEL) return 1;
  const cur = XP_TABLE[lvl];
  const next = XP_TABLE[lvl + 1];
  return (xp - cur) / (next - cur);
}

export const HITPOINTS_START_XP = xpForLevel(10);

/**
 * Classic combat level: 0.25 × (Defence + Hitpoints) + 0.325 × the best of melee (Attack + Strength),
 * Magic × 1.5 or Ranged × 1.5.
 */
export function combatLevel(attack: number, strength: number, defence: number, hitpoints: number, magic = 1, ranged = 1): number {
  const base = 0.25 * (defence + hitpoints);
  const offence = 0.325 * Math.max(attack + strength, Math.floor(magic * 1.5), Math.floor(ranged * 1.5));
  return Math.floor(base + offence);
}
