import type { SkillId } from './xp.ts';

export type EquipSlot = 'weapon' | 'shield' | 'helm' | 'body' | 'legs' | 'accessory';
/** v4 adds the 6th `accessory` slot (amulets & rings). */
export const EQUIP_SLOTS: EquipSlot[] = ['weapon', 'shield', 'helm', 'body', 'legs', 'accessory'];
/** The five slots a tiered armour/weapon set covers (everything but the accessory). */
export type ArmourSlot = Exclude<EquipSlot, 'accessory'>;
export const ARMOUR_SLOTS: ArmourSlot[] = ['weapon', 'shield', 'helm', 'body', 'legs'];
export type ItemKind = 'gear' | 'food' | 'raw' | 'log' | 'ore' | 'bar' | 'tool' | 'resource' | 'gem' | 'trophy' | 'junk';
/** How a weapon attacks: regular combat ticks use melee unless a bow (`ranged`) is wielded. */
export type WeaponStyle = 'melee' | 'ranged' | 'magic';

export interface Bonuses {
  att: number;
  str: number;
  def: number;
}

export interface ItemDef {
  id: string;
  name: string;
  kind: ItemKind;
  stackable: boolean;
  /** Base value in GP. Shops buy at full value and sell-back pays SELL_RATIO. */
  value: number;
  heal?: number;
  slot?: EquipSlot;
  tier?: TierId;
  bonuses?: Bonuses;
  magicBonus?: number;
  manaBonus?: number;
  /** Ranged accuracy & strength bonus (bows, accessories, Slayer Helm). */
  rangedBonus?: number;
  /** Bows set `ranged`; everything else attacks in melee. */
  weaponStyle?: WeaponStyle;
  /** Chase item (rare drop / reward): highlighted in loot and given a ground beam. */
  rare?: boolean;
  /** Extra rare-drop chance while equipped (0.25 = +25%). */
  rareDropBonus?: number;
  /** Accuracy & damage bonus against the active Slayer task monster (0.15 = +15%). */
  onTaskBonus?: number;
  /** Magic Staves: colour of the glowing crystal orb (3D hero + icons). */
  glow?: string;
  req?: { skill: SkillId; level: number };
  /** Pickaxes: Mining speed multiplier (shorter swing interval). */
  speed?: number;
  /** Hex colour used for icons and 3D tints. */
  color: string;
  icon: IconId;
  desc?: string;
}

export type IconId =
  | 'staff' | 'sword' | 'shield' | 'helm' | 'body' | 'legs' | 'fish' | 'meat' | 'log' | 'feather'
  | 'bone' | 'hide' | 'gem' | 'trophy' | 'bread' | 'burnt' | 'crown' | 'coins' | 'ore' | 'pickaxe'
  | 'bar' | 'bow' | 'amulet' | 'ring';

export const TIERS = ['bronze', 'iron', 'steel', 'mithril', 'adamant', 'rune'] as const;
export type TierId = (typeof TIERS)[number];

export const TIER_INFO: Record<TierId, { name: string; level: number; power: number; value: number; color: string }> = {
  bronze: { name: 'Bronze', level: 1, power: 4, value: 20, color: '#b0763a' },
  iron: { name: 'Iron', level: 5, power: 8, value: 60, color: '#8e8a86' },
  steel: { name: 'Steel', level: 12, power: 14, value: 180, color: '#c3c7cc' },
  // High tiers use darker, weathered metal swatches (tempered steel-blue, forged forest-slate, weathered steel-teal).
  mithril: { name: 'Mithril', level: 20, power: 22, value: 500, color: '#3b4f8c' },
  adamant: { name: 'Adamant', level: 30, power: 32, value: 1400, color: '#2c623d' },
  rune: { name: 'Runite', level: 40, power: 45, value: 4000, color: '#2a6e7c' },
};

const PIECES: Record<ArmourSlot, { label: string; icon: IconId; att: number; str: number; def: number; value: number; skill: SkillId }> = {
  weapon: { label: 'Sword', icon: 'sword', att: 1, str: 0.9, def: 0, value: 1, skill: 'attack' },
  shield: { label: 'Kiteshield', icon: 'shield', att: 0, str: 0, def: 0.8, value: 1.1, skill: 'defence' },
  helm: { label: 'Full Helm', icon: 'helm', att: 0, str: 0, def: 0.5, value: 0.8, skill: 'defence' },
  body: { label: 'Platebody', icon: 'body', att: 0, str: 0, def: 1.1, value: 1.6, skill: 'defence' },
  legs: { label: 'Platelegs', icon: 'legs', att: 0, str: 0, def: 0.8, value: 1.2, skill: 'defence' },
};

function gearItems(): ItemDef[] {
  const out: ItemDef[] = [];
  for (const tier of TIERS) {
    const t = TIER_INFO[tier];
    for (const slot of ARMOUR_SLOTS) {
      const p = PIECES[slot];
      out.push({
        id: `${tier}_${slot}`,
        name: `${t.name} ${p.label}`,
        kind: 'gear',
        stackable: false,
        value: Math.round(t.value * p.value),
        slot,
        tier,
        bonuses: { att: Math.round(t.power * p.att), str: Math.round(t.power * p.str), def: Math.round(t.power * p.def) },
        req: { skill: p.skill, level: t.level },
        color: t.color,
        icon: p.icon,
      });
    }
  }
  return out;
}

const BASE_ITEMS: ItemDef[] = [
  {
    id: 'apprentice_staff', name: 'Apprentice Staff', kind: 'gear', slot: 'weapon', stackable: false,
    req: { skill: 'magic', level: 1 }, value: 150, bonuses: { att: 2, str: 2, def: 0 },
    magicBonus: 6, manaBonus: 5, tier: 'bronze', color: '#8a6b48', glow: '#a6d8ff', icon: 'staff',
  },
  {
    id: 'elemental_staff', name: 'Elemental Staff', kind: 'gear', slot: 'weapon', stackable: false,
    req: { skill: 'magic', level: 20 }, value: 1200, bonuses: { att: 8, str: 6, def: 0 },
    magicBonus: 18, manaBonus: 15, tier: 'mithril', color: '#4d7ad8', glow: '#ff8a3a', icon: 'staff',
  },
  {
    id: 'runic_staff', name: 'Runic Staff', kind: 'gear', slot: 'weapon', stackable: false,
    req: { skill: 'magic', level: 35 }, value: 4200, bonuses: { att: 14, str: 10, def: 0 },
    magicBonus: 34, manaBonus: 30, tier: 'rune', color: '#2a6e7c', glow: '#62f4ff', icon: 'staff',
  },
  {
    id: 'demon_slayer_trophy', name: 'Demon Slayer Trophy', kind: 'trophy', stackable: false,
    value: 10000, color: '#d9483b', icon: 'trophy',
    desc: 'Awarded by Warden Kael for slaying the Lesser Demons of Ashen Peak.',
  },
  // Bows (Ranged): wielded in the weapon slot, regular combat ticks fire arrows.
  ...([
    ['shortbow', 'Shortbow', 1, 90, 6, '#9c7344'],
    ['oak_bow', 'Oak Bow', 10, 320, 14, '#8a5d34'],
    ['willow_bow', 'Willow Bow', 20, 950, 24, '#6b7a42'],
    ['yew_bow', 'Yew Bow', 30, 2400, 36, '#6d4428'],
    ['magic_bow', 'Magic Bow', 40, 5800, 50, '#2b5f7a'],
  ] as const).map(([id, name, lvl, value, rangedBonus, color]): ItemDef => ({
    id, name, kind: 'gear', slot: 'weapon', stackable: false, weaponStyle: 'ranged',
    req: { skill: 'ranged', level: lvl }, value, rangedBonus, bonuses: { att: 0, str: 0, def: 0 }, color, icon: 'bow',
    desc: `Fires arrows using your Ranged level (+${rangedBonus} Ranged).`,
  })),
  // Chase rare drops & accessories
  {
    id: 'demon_blade', name: 'Demon Blade', kind: 'gear', slot: 'weapon', stackable: false, rare: true, weaponStyle: 'melee',
    req: { skill: 'attack', level: 35 }, bonuses: { att: 42, str: 46, def: 2 }, value: 12000, color: '#9e2622', icon: 'sword',
    desc: 'A blade forged in demonfire. Rare drop from Lesser Demons and Emberfang.',
  },
  {
    id: 'rune_med_helm', name: 'Rune Med Helm', kind: 'gear', slot: 'helm', stackable: false, rare: true, tier: 'rune',
    req: { skill: 'defence', level: 40 }, bonuses: { att: 2, str: 2, def: 26 }, value: 6500, color: '#2a6e7c', icon: 'helm',
    desc: 'Rare drop from Lesser Demons.',
  },
  {
    id: 'amulet_of_power', name: 'Amulet of Power', kind: 'gear', slot: 'accessory', stackable: false, rare: true,
    bonuses: { att: 8, str: 8, def: 8 }, magicBonus: 8, rangedBonus: 8, value: 9000, color: '#d4a843', icon: 'amulet',
    desc: 'Rare drop from Dark Wizards and Skeletons.',
  },
  {
    id: 'ring_of_fortune', name: 'Ring of Fortune', kind: 'gear', slot: 'accessory', stackable: false, rare: true,
    bonuses: { att: 5, str: 5, def: 5 }, magicBonus: 5, rangedBonus: 5, rareDropBonus: 0.25, value: 14000, color: '#9b59d0', icon: 'ring',
    desc: '+25% rare drop chance.',
  },
  // Slayer reward (bought with Slayer Points from Master Thorne)
  {
    id: 'slayer_helm', name: 'Slayer Helm', kind: 'gear', slot: 'helm', stackable: false, rare: true,
    req: { skill: 'defence', level: 20 }, bonuses: { att: 6, str: 6, def: 18 }, magicBonus: 8, rangedBonus: 8, onTaskBonus: 0.15,
    value: 3500, color: '#5c2028', icon: 'helm', desc: '+15% accuracy & damage against your Slayer task.',
  },
  // Rare gems found while mining
  { id: 'uncut_sapphire', name: 'Uncut Sapphire', kind: 'gem', stackable: true, rare: true, value: 220, color: '#2f5fd0', icon: 'gem' },
  { id: 'uncut_emerald', name: 'Uncut Emerald', kind: 'gem', stackable: true, rare: true, value: 450, color: '#2fa05a', icon: 'gem' },
  { id: 'uncut_ruby', name: 'Uncut Ruby', kind: 'gem', stackable: true, rare: true, value: 900, color: '#c8243e', icon: 'gem' },
  { id: 'uncut_diamond', name: 'Uncut Diamond', kind: 'gem', stackable: true, rare: true, value: 2000, color: '#e8f4ff', icon: 'gem' },
  // Drops & resources
  { id: 'feathers', name: 'Feathers', kind: 'resource', stackable: true, value: 2, color: '#f2efe6', icon: 'feather' },
  { id: 'bones', name: 'Bones', kind: 'resource', stackable: true, value: 5, color: '#e6dcc4', icon: 'bone' },
  { id: 'cowhide', name: 'Cowhide', kind: 'resource', stackable: false, value: 25, color: '#a07a52', icon: 'hide' },
  { id: 'mystic_gem', name: 'Mystic Gem', kind: 'gem', stackable: true, value: 350, color: '#8e4fd1', icon: 'gem' },
  { id: 'ruby', name: 'Ruby', kind: 'gem', stackable: true, value: 900, color: '#d1304a', icon: 'gem' },
  { id: 'wyrm_scale', name: 'Wyrm Scale Trophy', kind: 'trophy', stackable: false, value: 5000, color: '#e0662a', icon: 'trophy', desc: 'Proof you slew Emberfang.' },
  { id: 'goblin_crown', name: "Grimgor's Crown", kind: 'trophy', stackable: false, value: 7500, color: '#d4a843', icon: 'crown', desc: 'Party Quest trophy.' },
  { id: 'burnt_food', name: 'Burnt Food', kind: 'junk', stackable: false, value: 0, color: '#3a2a20', icon: 'burnt' },
  // Raw food
  { id: 'raw_chicken', name: 'Raw Chicken', kind: 'raw', stackable: false, value: 4, color: '#f0b8a8', icon: 'meat' },
  { id: 'raw_rat_meat', name: 'Raw Rat Meat', kind: 'raw', stackable: false, value: 2, color: '#d89a8c', icon: 'meat' },
  { id: 'raw_beef', name: 'Raw Beef', kind: 'raw', stackable: false, value: 5, color: '#d0525a', icon: 'meat' },
  { id: 'raw_shrimp', name: 'Raw Shrimp', kind: 'raw', stackable: false, value: 5, color: '#f2a090', icon: 'fish' },
  { id: 'raw_trout', name: 'Raw Trout', kind: 'raw', stackable: false, value: 15, color: '#9cb0a0', icon: 'fish' },
  { id: 'raw_lobster', name: 'Raw Lobster', kind: 'raw', stackable: false, value: 60, color: '#c04a3a', icon: 'fish' },
  { id: 'raw_swordfish', name: 'Raw Swordfish', kind: 'raw', stackable: false, value: 120, color: '#7a8cc8', icon: 'fish' },
  // Cooked food
  { id: 'cooked_chicken', name: 'Cooked Chicken', kind: 'food', stackable: false, value: 6, heal: 3, color: '#c88a4a', icon: 'meat' },
  { id: 'cooked_rat_meat', name: 'Cooked Rat Meat', kind: 'food', stackable: false, value: 4, heal: 2, color: '#a8704a', icon: 'meat' },
  { id: 'cooked_beef', name: 'Cooked Beef', kind: 'food', stackable: false, value: 8, heal: 4, color: '#8a4a32', icon: 'meat' },
  { id: 'shrimp', name: 'Shrimp', kind: 'food', stackable: false, value: 10, heal: 3, color: '#e88a6a', icon: 'fish' },
  { id: 'trout', name: 'Trout', kind: 'food', stackable: false, value: 30, heal: 7, color: '#c8986a', icon: 'fish' },
  { id: 'lobster', name: 'Lobster', kind: 'food', stackable: false, value: 120, heal: 12, color: '#e0503a', icon: 'fish' },
  { id: 'swordfish', name: 'Swordfish', kind: 'food', stackable: false, value: 220, heal: 14, color: '#5a78c8', icon: 'fish' },
  { id: 'bread', name: 'Bread', kind: 'food', stackable: false, value: 12, heal: 5, color: '#d8a85a', icon: 'bread' },
  // Logs
  { id: 'logs', name: 'Logs', kind: 'log', stackable: false, value: 4, color: '#8a6238', icon: 'log' },
  { id: 'oak_logs', name: 'Oak Logs', kind: 'log', stackable: false, value: 20, color: '#a87a48', icon: 'log' },
  { id: 'willow_logs', name: 'Willow Logs', kind: 'log', stackable: false, value: 45, color: '#9a9a52', icon: 'log' },
  { id: 'maple_logs', name: 'Maple Logs', kind: 'log', stackable: false, value: 90, color: '#c0703a', icon: 'log' },
  // Ores (Mining) — store pays SELL_RATIO of value: ~15 / 35 / 65 / 120 / 230 / 450 gp.
  { id: 'copper_ore', name: 'Copper Ore', kind: 'ore', stackable: false, value: 30, color: '#c8743a', icon: 'ore' },
  { id: 'iron_ore', name: 'Iron Ore', kind: 'ore', stackable: false, value: 70, color: '#8a5a48', icon: 'ore' },
  { id: 'coal', name: 'Coal', kind: 'ore', stackable: false, value: 130, color: '#2a2a2e', icon: 'ore' },
  { id: 'mithril_ore', name: 'Mithril Ore', kind: 'ore', stackable: false, value: 240, color: '#4a5fa8', icon: 'ore' },
  { id: 'adamantite_ore', name: 'Adamantite Ore', kind: 'ore', stackable: false, value: 460, color: '#3f8a52', icon: 'ore' },
  { id: 'runite_ore', name: 'Runite Ore', kind: 'ore', stackable: false, value: 900, color: '#3fb6c8', icon: 'ore' },
];

/** Metal bars (Smithing): smelted from ores, forged into gear. Value in GP. */
export const BAR_INFO: { tier: TierId; level: number; value: number }[] = [
  { tier: 'bronze', level: 1, value: 50 },
  { tier: 'iron', level: 15, value: 110 },
  { tier: 'steel', level: 30, value: 240 },
  { tier: 'mithril', level: 45, value: 460 },
  { tier: 'adamant', level: 60, value: 850 },
  { tier: 'rune', level: 75, value: 1600 },
];

function barItems(): ItemDef[] {
  return BAR_INFO.map((b) => ({
    id: `${b.tier}_bar`,
    name: `${b.tier === 'rune' ? 'Rune' : TIER_INFO[b.tier].name} Bar`,
    kind: 'bar' as const,
    stackable: false,
    value: b.value,
    tier: b.tier,
    color: TIER_INFO[b.tier].color,
    icon: 'bar' as const,
  }));
}

/** Pickaxe tiers: the best one you own (bag, bank or equipped) whose Mining level you meet is used automatically. */
export const PICKAXE_INFO: { tier: TierId; level: number; price: number; speed: number }[] = [
  { tier: 'bronze', level: 1, price: 120, speed: 1.15 },
  { tier: 'iron', level: 10, price: 350, speed: 1.3 },
  { tier: 'steel', level: 25, price: 950, speed: 1.5 },
  { tier: 'mithril', level: 40, price: 2400, speed: 1.75 },
  { tier: 'rune', level: 60, price: 6500, speed: 2.1 },
];

function pickaxeItems(): ItemDef[] {
  return PICKAXE_INFO.map((p) => ({
    id: `${p.tier}_pickaxe`,
    name: `${TIER_INFO[p.tier].name === 'Runite' ? 'Rune' : TIER_INFO[p.tier].name} Pickaxe`,
    kind: 'tool' as const,
    stackable: false,
    value: p.price,
    tier: p.tier,
    speed: p.speed,
    req: { skill: 'mining' as const, level: p.level },
    color: TIER_INFO[p.tier].color,
    icon: 'pickaxe' as const,
    desc: `Mines ${Math.round((p.speed - 1) * 100)}% faster. Used automatically from your bag or bank.`,
  }));
}

export const ITEM_LIST: ItemDef[] = [...BASE_ITEMS, ...gearItems(), ...pickaxeItems(), ...barItems()];
export const ITEMS: Record<string, ItemDef> = Object.fromEntries(ITEM_LIST.map((i) => [i.id, i]));

export function getItem(id: string): ItemDef {
  const it = Object.hasOwn(ITEMS, id) ? ITEMS[id] : undefined;
  if (!it) throw new Error(`Unknown item: ${id}`);
  return it;
}

export function isItem(id: string): boolean {
  return Object.hasOwn(ITEMS, id);
}

export const SELL_RATIO = 0.5;
export function sellPrice(id: string): number {
  return Math.floor(getItem(id).value * SELL_RATIO);
}
