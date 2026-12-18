import { recordQuestEvent } from './quests.ts';
import { TICK_MS } from './combat.ts';
import { addItem, capacityFor, countItem, MAX_SAFE_QUANTITY, removeItem } from './inventory.ts';
import { EQUIP_SLOTS, getItem, isItem, PICKAXE_INFO, type ItemDef } from './items.ts';
import { grantXp, level, rareDropBonus, type Player } from './player.ts';
import type { Rng } from './rng.ts';
import type { SkillId } from './xp.ts';

export type GatherSkill = 'woodcutting' | 'fishing' | 'mining';

export interface GatherNode {
  id: string;
  name: string;
  skill: GatherSkill;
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

export const ORE_ROCKS: GatherNode[] = [
  { id: 'copper_rock', name: 'Copper Rock', skill: 'mining', level: 1, xp: 18, product: 'copper_ore', base: 0.5, color: '#c8743a' },
  { id: 'iron_rock', name: 'Iron Rock', skill: 'mining', level: 15, xp: 35, product: 'iron_ore', base: 0.45, color: '#8a5a48' },
  { id: 'coal_rock', name: 'Coal Rock', skill: 'mining', level: 30, xp: 50, product: 'coal', base: 0.4, color: '#2a2a2e' },
  { id: 'mithril_rock', name: 'Mithril Rock', skill: 'mining', level: 45, xp: 80, product: 'mithril_ore', base: 0.35, color: '#4a5fa8' },
  { id: 'adamantite_rock', name: 'Adamantite Rock', skill: 'mining', level: 60, xp: 95, product: 'adamantite_ore', base: 0.3, color: '#3f8a52' },
  { id: 'runite_rock', name: 'Runite Rock', skill: 'mining', level: 75, xp: 125, product: 'runite_ore', base: 0.25, color: '#3fb6c8' },
];

export const GATHER_NODES: Record<string, GatherNode> = Object.fromEntries([...TREES, ...FISHING_SPOTS, ...ORE_ROCKS].map((n) => [n.id, n]));

export function isGatherNode(id: string): boolean {
  return Object.hasOwn(GATHER_NODES, id);
}

// ---------------------------------------------------------------- pickaxes

export const PICKAXE_IDS: string[] = PICKAXE_INFO.map((p) => `${p.tier}_pickaxe`);

/**
 * The best pickaxe the player owns (bag, bank or equipped) whose Mining requirement they meet.
 * OSRS-style QoL: no need to equip it — it is used automatically.
 */
export interface PickaxeAdvice {
  /** Best pickaxe the player can use at their Mining level. */
  id: string;
  name: string;
  price: number;
  level: number;
  /** The next tier and the Mining level that unlocks it (null at the top tier). */
  next: { id: string; name: string; level: number } | null;
}

/** Which pickaxe to buy for a given Mining level (never one the player can't use yet). */
export function recommendedPickaxe(miningLevel: number): PickaxeAdvice {
  let i = 0;
  for (let k = 0; k < PICKAXE_INFO.length; k++) if (PICKAXE_INFO[k].level <= miningLevel) i = k;
  const cur = PICKAXE_INFO[i];
  const nxt = PICKAXE_INFO[i + 1];
  const id = `${cur.tier}_pickaxe`;
  return {
    id,
    name: getItem(id).name,
    price: cur.price,
    level: cur.level,
    next: nxt ? { id: `${nxt.tier}_pickaxe`, name: getItem(`${nxt.tier}_pickaxe`).name, level: nxt.level } : null,
  };
}

/** One-line shop hint for a player without a usable pickaxe. */
export function pickaxeHint(p: Player): string {
  const rec = recommendedPickaxe(level(p, 'mining'));
  const next = rec.next ? ` ${rec.next.name.replace(' Pickaxe', '')} unlocks at Mining ${rec.next.level}.` : '';
  return `Buy a ${rec.name} (${rec.price} GP) at the General Store.${next}`;
}

export function bestPickaxe(p: Player): ItemDef | null {
  const mining = level(p, 'mining');
  const owned = new Set<string>();
  for (const s of p.inventory) if (s) owned.add(s.id);
  for (const [id, q] of Object.entries(p.bank)) if (q > 0) owned.add(id);
  for (const slot of EQUIP_SLOTS) {
    const id = p.equipment[slot];
    if (id) owned.add(id);
  }
  for (let i = PICKAXE_IDS.length - 1; i >= 0; i--) {
    const id = PICKAXE_IDS[i];
    if (!owned.has(id) || !isItem(id)) continue;
    const def = getItem(id);
    if (!def.req || mining >= def.req.level) return def;
  }
  return null;
}

/** Mining speed multiplier from the best usable pickaxe (0 = no pickaxe, cannot mine). */
export function miningSpeed(p: Player): number {
  return bestPickaxe(p)?.speed ?? 0;
}

/** Milliseconds between skilling attempts. Mining swings faster with better pickaxes. */
export function skillTickMs(p: Player, nodeId: string | null): number {
  const node = nodeId && isGatherNode(nodeId) ? GATHER_NODES[nodeId] : null;
  if (!node || node.skill !== 'mining') return TICK_MS;
  const speed = miningSpeed(p);
  return speed > 0 ? Math.round(TICK_MS / speed) : TICK_MS;
}

const ATTEMPT_MSG: Record<GatherSkill, string> = {
  woodcutting: 'You swing your axe at the tree.',
  fishing: 'You attempt to catch a fish.',
  mining: 'You swing your pickaxe at the rock.',
};

const STAT_KEY = { woodcutting: 'logsCut', fishing: 'fishCaught', mining: 'oresMined' } as const;

export function gatherChance(skillLevel: number, node: GatherNode): number {
  if (skillLevel < node.level) return 0;
  return Math.min(0.95, node.base + (skillLevel - node.level) * 0.02);
}

/** Base chance of a bonus uncut gem on each successful ore mined (boosted by rare-drop bonuses). */
export const GEM_CHANCE = 0.05;
/** Which gem: cumulative weights (sapphire 50%, emerald 30%, ruby 15%, diamond 5%). */
export const GEM_TABLE: { id: string; weight: number }[] = [
  { id: 'uncut_sapphire', weight: 0.5 },
  { id: 'uncut_emerald', weight: 0.3 },
  { id: 'uncut_ruby', weight: 0.15 },
  { id: 'uncut_diamond', weight: 0.05 },
];

export function gemChance(p: Player): number {
  return Math.min(1, GEM_CHANCE * (1 + rareDropBonus(p)));
}

/** Roll the bonus gem for one successful mine (null = none). Consumes 1 rng value, +1 on a hit. */
export function rollGem(p: Player, rng: Rng): string | null {
  if (rng() >= gemChance(p)) return null;
  let r = rng();
  for (const g of GEM_TABLE) {
    if (r < g.weight) return g.id;
    r -= g.weight;
  }
  return GEM_TABLE[GEM_TABLE.length - 1].id;
}

export interface SkillResult {
  player: Player;
  ok: boolean;
  success: boolean;
  message: string;
  xp?: number;
  levelUp?: { skill: SkillId; level: number } | null;
  stop?: boolean;
  /** Bonus uncut gem found while mining (already added to the bag). */
  gem?: string;
}

export function gather(p: Player, nodeId: string, rng: Rng): SkillResult {
  const node = isGatherNode(nodeId) ? GATHER_NODES[nodeId] : undefined;
  if (!node) return { player: p, ok: false, success: false, message: 'Nothing here.', stop: true };
  const lvl = level(p, node.skill);
  if (lvl < node.level) return { player: p, ok: false, success: false, message: `You need level ${node.level} to do that.`, stop: true };
  if (node.skill === 'mining' && !bestPickaxe(p)) {
    return { player: p, ok: false, success: false, message: 'You need a pickaxe to mine this rock. Buy one at the General Store.', stop: true };
  }
  if (capacityFor(p.inventory, node.product) <= 0) return { player: p, ok: false, success: false, message: 'Your inventory is too full to hold any more.', stop: true };
  if (rng() >= gatherChance(lvl, node)) {
    return { player: p, ok: true, success: false, message: ATTEMPT_MSG[node.skill] };
  }
  let inv = addItem(p.inventory, node.product, 1).inv;
  // Mining: small chance of a bonus uncut gem (kept only if the bag has room for it).
  let gem: string | undefined;
  if (node.skill === 'mining') {
    const g = rollGem(p, rng);
    if (g) {
      const added = addItem(inv, g, 1);
      if (added.added > 0) {
        inv = added.inv;
        gem = g;
      }
    }
  }
  const statKey = STAT_KEY[node.skill];
  const stats = { ...p.stats, [statKey]: Math.min(MAX_SAFE_QUANTITY, p.stats[statKey] + 1) };
  const r = grantXp({ ...p, inventory: inv, stats }, node.skill, node.xp);
  const found = gem ? ` You find an ${getItem(gem).name}!` : '';
  return {
    player: node.skill === 'mining' ? recordQuestEvent(r.player, { kind: 'mine', itemId: node.product }) : r.player,
    ok: true,
    success: true,
    xp: node.xp,
    levelUp: r.levelUp ? { skill: node.skill, level: r.levelUp } : null,
    ...(gem ? { gem } : {}),
    message: node.skill === 'mining' ? `You manage to mine some ${getItem(node.product).name.toLowerCase()}.${found}` : `You get some ${getItem(node.product).name.toLowerCase()}.`,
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
    player: recordQuestEvent(r.player, { kind: 'cook', itemId: recipe.cooked }),
    ok: true,
    success: true,
    xp: recipe.xp,
    levelUp: r.levelUp ? { skill: 'cooking', level: r.levelUp } : null,
    message: `You cook the ${getItem(recipe.cooked).name.toLowerCase()}.`,
  };
}
