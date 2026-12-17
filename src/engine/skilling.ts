import { addItem, capacityFor, countItem, removeItem } from './inventory.ts';
import { getItem } from './items.ts';
import { grantXp, level, type Player } from './player.ts';
import type { Rng } from './rng.ts';
import type { SkillId } from './xp.ts';

export interface GatherNode {
  id: string;
  name: string;
  skill: 'woodcutting' | 'fishing';
  level: number;
  xp: number;
  product: string;
  /** Base success chance at the required level. */
  base: number;
  color: string;
}

export const TREES: GatherNode[] = [
  { id: 'tree', name: 'Tree', skill: 'woodcutting', level: 1, xp: 25, product: 'logs', base: 0.55, color: '#3f7a32' },
  { id: 'oak', name: 'Oak Tree', skill: 'woodcutting', level: 10, xp: 38, product: 'oak_logs', base: 0.45, color: '#4f6a28' },
  { id: 'willow', name: 'Willow Tree', skill: 'woodcutting', level: 20, xp: 68, product: 'willow_logs', base: 0.4, color: '#7a8a3a' },
  { id: 'maple', name: 'Maple Tree', skill: 'woodcutting', level: 30, xp: 100, product: 'maple_logs', base: 0.35, color: '#b8582a' },
];

export const FISHING_SPOTS: GatherNode[] = [
  { id: 'shrimp_spot', name: 'Shrimp', skill: 'fishing', level: 1, xp: 10, product: 'raw_shrimp', base: 0.55, color: '#4a8ac8' },
  { id: 'trout_spot', name: 'Trout', skill: 'fishing', level: 10, xp: 50, product: 'raw_trout', base: 0.45, color: '#3a7ab8' },
  { id: 'lobster_spot', name: 'Lobster', skill: 'fishing', level: 20, xp: 90, product: 'raw_lobster', base: 0.4, color: '#2a6aa8' },
  { id: 'swordfish_spot', name: 'Swordfish', skill: 'fishing', level: 30, xp: 100, product: 'raw_swordfish', base: 0.35, color: '#1a5a98' },
];

export const GATHER_NODES: Record<string, GatherNode> = Object.fromEntries([...TREES, ...FISHING_SPOTS].map((n) => [n.id, n]));

export function gatherChance(skillLevel: number, node: GatherNode): number {
  if (skillLevel < node.level) return 0;
  return Math.min(0.95, node.base + (skillLevel - node.level) * 0.02);
}

export interface SkillResult {
  player: Player;
  ok: boolean;
  success: boolean;
  message: string;
  xp?: number;
  levelUp?: { skill: SkillId; level: number } | null;
  stop?: boolean;
}

export function gather(p: Player, nodeId: string, rng: Rng): SkillResult {
  const node = GATHER_NODES[nodeId];
  if (!node) return { player: p, ok: false, success: false, message: 'Nothing here.', stop: true };
  const lvl = level(p, node.skill);
  if (lvl < node.level) return { player: p, ok: false, success: false, message: `You need level ${node.level} to do that.`, stop: true };
  if (capacityFor(p.inventory, node.product) <= 0) return { player: p, ok: false, success: false, message: 'Your inventory is too full to hold any more.', stop: true };
  if (rng() >= gatherChance(lvl, node)) {
    return { player: p, ok: true, success: false, message: node.skill === 'woodcutting' ? 'You swing your axe at the tree.' : 'You attempt to catch a fish.' };
  }
  const inv = addItem(p.inventory, node.product, 1).inv;
  const statKey = node.skill === 'woodcutting' ? 'logsCut' : 'fishCaught';
  const r = grantXp({ ...p, inventory: inv, stats: { ...p.stats, [statKey]: p.stats[statKey] + 1 } }, node.skill, node.xp);
  return {
    player: r.player,
    ok: true,
    success: true,
    xp: node.xp,
    levelUp: r.levelUp ? { skill: node.skill, level: r.levelUp } : null,
    message: `You get some ${getItem(node.product).name.toLowerCase()}.`,
  };
}

export interface Recipe {
  raw: string;
  cooked: string;
  level: number;
  /** Level at which you never burn. */
  mastery: number;
  xp: number;
}

export const RECIPES: Recipe[] = [
  { raw: 'raw_rat_meat', cooked: 'cooked_rat_meat', level: 1, mastery: 20, xp: 20 },
  { raw: 'raw_chicken', cooked: 'cooked_chicken', level: 1, mastery: 25, xp: 30 },
  { raw: 'raw_beef', cooked: 'cooked_beef', level: 1, mastery: 25, xp: 30 },
  { raw: 'raw_shrimp', cooked: 'shrimp', level: 1, mastery: 30, xp: 30 },
  { raw: 'raw_trout', cooked: 'trout', level: 10, mastery: 45, xp: 70 },
  { raw: 'raw_lobster', cooked: 'lobster', level: 20, mastery: 64, xp: 120 },
  { raw: 'raw_swordfish', cooked: 'swordfish', level: 30, mastery: 80, xp: 140 },
];

export const RECIPE_MAP: Record<string, Recipe> = Object.fromEntries(RECIPES.map((r) => [r.raw, r]));

export const MAX_BURN = 0.6;

/** Burn chance falls linearly from 60% at the required level to 0% at mastery. */
export function burnChance(cookingLevel: number, recipe: Recipe): number {
  if (cookingLevel < recipe.level) return 1;
  if (cookingLevel >= recipe.mastery) return 0;
  return (MAX_BURN * (recipe.mastery - cookingLevel)) / (recipe.mastery - recipe.level);
}

export function cook(p: Player, rawId: string, rng: Rng): SkillResult {
  const recipe = RECIPE_MAP[rawId];
  if (!recipe) return { player: p, ok: false, success: false, message: 'You can\u2019t cook that.', stop: true };
  const lvl = level(p, 'cooking');
  if (lvl < recipe.level) return { player: p, ok: false, success: false, message: `You need Cooking level ${recipe.level}.`, stop: true };
  if (countItem(p.inventory, rawId) <= 0) return { player: p, ok: false, success: false, message: 'You have nothing left to cook.', stop: true };
  // Removing one raw item frees a slot, so adding the result always fits.
  let inv = removeItem(p.inventory, rawId, 1).inv;
  const burnt = rng() < burnChance(lvl, recipe);
  inv = addItem(inv, burnt ? 'burnt_food' : recipe.cooked, 1).inv;
  const stats = { ...p.stats, itemsCooked: p.stats.itemsCooked + 1 };
  if (burnt) {
    return { player: { ...p, inventory: inv, stats }, ok: true, success: false, message: 'You accidentally burn it.' };
  }
  const r = grantXp({ ...p, inventory: inv, stats }, 'cooking', recipe.xp);
  return {
    player: r.player,
    ok: true,
    success: true,
    xp: recipe.xp,
    levelUp: r.levelUp ? { skill: 'cooking', level: r.levelUp } : null,
    message: `You cook the ${getItem(recipe.cooked).name.toLowerCase()}.`,
  };
}
