/**
 * Smithing (10th skill): smelt ores into bars at a furnace, forge bars into gear & pickaxes at an anvil.
 * Pure and atomic: requirements and every input are checked before anything is removed, inputs are taken
 * from the bag only, and removing at least one non-stackable input always frees room for the product.
 */
import { addItem, capacityFor, countItem, MAX_SAFE_QUANTITY, removeItem } from './inventory.ts';
import { BAR_INFO, getItem, isItem, PICKAXE_INFO, TIER_INFO, type ArmourSlot, type TierId } from './items.ts';
import { grantXp, level, type Player } from './player.ts';
import type { SkillId } from './xp.ts';

export interface ItemQty {
  id: string;
  qty: number;
}

export interface SmeltRecipe {
  /** Bar item id (also the recipe id). */
  id: string;
  tier: TierId;
  level: number;
  xp: number;
  inputs: ItemQty[];
}

const SMELT_XP: Record<TierId, number> = { bronze: 18, iron: 35, steel: 60, mithril: 95, adamant: 140, rune: 210 };
const SMELT_INPUTS: Record<TierId, ItemQty[]> = {
  bronze: [{ id: 'copper_ore', qty: 1 }],
  iron: [{ id: 'iron_ore', qty: 1 }],
  steel: [{ id: 'iron_ore', qty: 1 }, { id: 'coal', qty: 1 }],
  mithril: [{ id: 'mithril_ore', qty: 1 }, { id: 'coal', qty: 1 }],
  adamant: [{ id: 'adamantite_ore', qty: 1 }, { id: 'coal', qty: 2 }],
  rune: [{ id: 'runite_ore', qty: 1 }, { id: 'coal', qty: 2 }],
};

export const SMELT_RECIPES: SmeltRecipe[] = BAR_INFO.map((b) => ({
  id: `${b.tier}_bar`,
  tier: b.tier,
  level: b.level,
  xp: SMELT_XP[b.tier],
  inputs: SMELT_INPUTS[b.tier],
}));
export const SMELT_MAP: Record<string, SmeltRecipe> = Object.fromEntries(SMELT_RECIPES.map((r) => [r.id, r]));

export type ForgePiece = ArmourSlot | 'pickaxe';

export interface ForgeRecipe {
  /** Product item id (also the recipe id), e.g. `rune_body`, `iron_pickaxe`. */
  id: string;
  tier: TierId;
  piece: ForgePiece;
  bar: string;
  bars: number;
  level: number;
  xp: number;
}

/** Bars per piece and the Smithing levels above the bar's smelting level it unlocks at. */
export const FORGE_PIECES: { piece: ForgePiece; bars: number; offset: number }[] = [
  { piece: 'weapon', bars: 1, offset: 1 },
  { piece: 'helm', bars: 1, offset: 3 },
  { piece: 'pickaxe', bars: 2, offset: 5 },
  { piece: 'shield', bars: 2, offset: 7 },
  { piece: 'legs', bars: 2, offset: 10 },
  { piece: 'body', bars: 3, offset: 13 },
];

/** Generous XP per bar used when forging. */
const FORGE_XP_PER_BAR: Record<TierId, number> = { bronze: 25, iron: 50, steel: 80, mithril: 120, adamant: 170, rune: 240 };

function forgeRecipes(): ForgeRecipe[] {
  const out: ForgeRecipe[] = [];
  for (const b of BAR_INFO) {
    for (const f of FORGE_PIECES) {
      const id = `${b.tier}_${f.piece}`;
      // Only tiers that have the piece (there is no Adamant pickaxe).
      if (f.piece === 'pickaxe' && !PICKAXE_INFO.some((p) => p.tier === b.tier)) continue;
      if (!isItem(id)) continue;
      out.push({
        id, tier: b.tier, piece: f.piece, bar: `${b.tier}_bar`, bars: f.bars,
        level: Math.min(99, b.level + f.offset), xp: f.bars * FORGE_XP_PER_BAR[b.tier],
      });
    }
  }
  return out;
}

export const FORGE_RECIPES: ForgeRecipe[] = forgeRecipes();
export const FORGE_MAP: Record<string, ForgeRecipe> = Object.fromEntries(FORGE_RECIPES.map((r) => [r.id, r]));

export interface SmithCheck {
  ok: boolean;
  reason?: string;
}

export interface SmithResult {
  player: Player;
  ok: boolean;
  message: string;
  /** The item made. */
  product?: string;
  xp?: number;
  levelUp?: { skill: SkillId; level: number } | null;
}

function check(p: Player, lvl: number, inputs: ItemQty[], product: string): SmithCheck {
  if (level(p, 'smithing') < lvl) return { ok: false, reason: `You need Smithing level ${lvl}.` };
  for (const it of inputs) {
    if (countItem(p.inventory, it.id) < it.qty) {
      return { ok: false, reason: `You need ${it.qty} \u00d7 ${getItem(it.id).name} in your bag.` };
    }
  }
  // Inputs are non-stackable, so taking them frees a slot; still, never let a product vanish.
  const freed = inputs.some((it) => !getItem(it.id).stackable);
  if (!freed && capacityFor(p.inventory, product) <= 0) return { ok: false, reason: 'Your inventory is full.' };
  return { ok: true };
}

/** Remove every input then add the product; returns null (no change) if anything doesn't add up. */
function craft(p: Player, inputs: ItemQty[], product: string, skillXp: number): { player: Player; levelUp: number | null } | null {
  let inv = p.inventory;
  for (const it of inputs) {
    const r = removeItem(inv, it.id, it.qty);
    if (r.removed !== it.qty) return null;
    inv = r.inv;
  }
  const add = addItem(inv, product, 1);
  if (add.added !== 1) return null;
  const stats = { ...p.stats, itemsSmithed: Math.min(MAX_SAFE_QUANTITY, (p.stats.itemsSmithed ?? 0) + 1) };
  const r = grantXp({ ...p, inventory: add.inv, stats }, 'smithing', skillXp);
  return { player: r.player, levelUp: r.levelUp };
}

export function canSmelt(p: Player, barId: string): SmithCheck {
  const r = Object.hasOwn(SMELT_MAP, barId) ? SMELT_MAP[barId] : undefined;
  if (!r) return { ok: false, reason: 'You can\u2019t smelt that.' };
  return check(p, r.level, r.inputs, r.id);
}

/** Smelt one bar (ores → bar, Smithing XP). */
export function smeltOnce(p: Player, barId: string): SmithResult {
  const c = canSmelt(p, barId);
  if (!c.ok) return { player: p, ok: false, message: c.reason ?? 'You can\u2019t smelt that.' };
  const r = SMELT_MAP[barId];
  const done = craft(p, r.inputs, r.id, r.xp);
  if (!done) return { player: p, ok: false, message: 'You can\u2019t smelt that.' };
  return {
    player: done.player, ok: true, product: r.id, xp: r.xp,
    levelUp: done.levelUp ? { skill: 'smithing', level: done.levelUp } : null,
    message: `You smelt a ${getItem(r.id).name.toLowerCase()}.`,
  };
}

export function canForge(p: Player, recipeId: string): SmithCheck {
  const r = Object.hasOwn(FORGE_MAP, recipeId) ? FORGE_MAP[recipeId] : undefined;
  if (!r) return { ok: false, reason: 'You can\u2019t forge that.' };
  return check(p, r.level, [{ id: r.bar, qty: r.bars }], r.id);
}

/** Forge one item from bars at the anvil. */
export function forgeOnce(p: Player, recipeId: string): SmithResult {
  const c = canForge(p, recipeId);
  if (!c.ok) return { player: p, ok: false, message: c.reason ?? 'You can\u2019t forge that.' };
  const r = FORGE_MAP[recipeId];
  const done = craft(p, [{ id: r.bar, qty: r.bars }], r.id, r.xp);
  if (!done) return { player: p, ok: false, message: 'You can\u2019t forge that.' };
  return {
    player: done.player, ok: true, product: r.id, xp: r.xp,
    levelUp: done.levelUp ? { skill: 'smithing', level: done.levelUp } : null,
    message: `You hammer the ${r.bars > 1 ? `${r.bars} bars` : 'bar'} into ${/^[aeiou]/i.test(getItem(r.id).name) ? 'an' : 'a'} ${getItem(r.id).name}.`,
  };
}

/** Display name of a tier's metal ("Rune" rather than "Runite"). */
export function metalName(tier: TierId): string {
  return tier === 'rune' ? 'Rune' : TIER_INFO[tier].name;
}
