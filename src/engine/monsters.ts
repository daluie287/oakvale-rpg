export type ZoneId = 'farm' | 'woods' | 'crypt' | 'peak';
export type MonsterShape = 'chicken' | 'rat' | 'cow' | 'goblin' | 'skeleton' | 'wizard' | 'demon' | 'wyrm' | 'gatekeeper' | 'shaman' | 'king';

export interface Drop {
  item: string;
  min: number;
  max: number;
  /** Probability 0..1 */
  chance: number;
  /** Chase drop: its chance is boosted by the Ring of Fortune / Rare Drop Charm. */
  rare?: boolean;
}

/** Combat triangle styles: Melee beats Ranged, Ranged beats Magic, Magic beats Melee. */
export type AttackStyle = 'melee' | 'ranged' | 'magic';

/** The style a monster of `style` is weak to (the one that beats it in the triangle). */
export function monsterWeakness(style: AttackStyle): AttackStyle {
  return style === 'melee' ? 'magic' : style === 'magic' ? 'ranged' : 'melee';
}

export interface MonsterDef {
  id: string;
  name: string;
  level: number;
  hp: number;
  /** Attack / Strength / Defence levels. */
  att: number;
  str: number;
  def: number;
  maxHit: number;
  defBonus: number;
  zone: ZoneId | 'vault';
  /** How it fights (and so what it is weak / strong against in the combat triangle). */
  combatStyle: AttackStyle;
  gp: [number, number];
  drops: Drop[];
  shape: MonsterShape;
  color: string;
  boss?: boolean;
  scale?: number;
}

export const MONSTER_LIST: MonsterDef[] = [
  {
    id: 'chicken', name: 'Chicken', level: 1, hp: 3, att: 1, str: 1, def: 1, maxHit: 1, defBonus: 0, zone: 'farm', combatStyle: 'melee',
    gp: [0, 3], shape: 'chicken', color: '#f4f1e8', scale: 0.7,
    drops: [
      { item: 'feathers', min: 3, max: 10, chance: 1 },
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'raw_chicken', min: 1, max: 1, chance: 0.9 },
    ],
  },
  {
    id: 'giant_rat', name: 'Giant Rat', level: 3, hp: 5, att: 2, str: 2, def: 2, maxHit: 1, defBonus: 0, zone: 'farm', combatStyle: 'melee',
    gp: [1, 6], shape: 'rat', color: '#6e5a48', scale: 0.8,
    drops: [
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'raw_rat_meat', min: 1, max: 1, chance: 0.85 },
    ],
  },
  {
    id: 'cow', name: 'Cow', level: 5, hp: 8, att: 1, str: 3, def: 3, maxHit: 1, defBonus: 2, zone: 'farm', combatStyle: 'melee',
    gp: [2, 8], shape: 'cow', color: '#e8e2d6', scale: 1.1,
    drops: [
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'raw_beef', min: 1, max: 1, chance: 1 },
      { item: 'cowhide', min: 1, max: 1, chance: 0.8 },
    ],
  },
  {
    id: 'goblin', name: 'Goblin', level: 8, hp: 12, att: 6, str: 6, def: 5, maxHit: 2, defBonus: 4, zone: 'woods', combatStyle: 'melee',
    gp: [5, 25], shape: 'goblin', color: '#5f8a3a',
    drops: [
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'bronze_weapon', min: 1, max: 1, chance: 0.08 },
      { item: 'bronze_helm', min: 1, max: 1, chance: 0.08 },
      { item: 'bronze_shield', min: 1, max: 1, chance: 0.05 },
      { item: 'iron_weapon', min: 1, max: 1, chance: 0.03 },
    ],
  },
  {
    id: 'goblin_raider', name: 'Goblin Raider', level: 12, hp: 18, att: 10, str: 10, def: 9, maxHit: 3, defBonus: 10, zone: 'woods', combatStyle: 'ranged',
    gp: [12, 45], shape: 'goblin', color: '#4a7a2c', scale: 1.15,
    drops: [
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'iron_weapon', min: 1, max: 1, chance: 0.06 },
      { item: 'iron_helm', min: 1, max: 1, chance: 0.06 },
      { item: 'iron_shield', min: 1, max: 1, chance: 0.05 },
      { item: 'iron_body', min: 1, max: 1, chance: 0.03 },
      { item: 'iron_legs', min: 1, max: 1, chance: 0.04 },
      { item: 'bronze_body', min: 1, max: 1, chance: 0.06 },
      { item: 'bronze_legs', min: 1, max: 1, chance: 0.06 },
    ],
  },
  {
    id: 'skeleton', name: 'Skeleton', level: 18, hp: 26, att: 16, str: 15, def: 14, maxHit: 4, defBonus: 18, zone: 'crypt', combatStyle: 'melee',
    gp: [25, 80], shape: 'skeleton', color: '#e0dccd',
    drops: [
      { item: 'bones', min: 2, max: 4, chance: 1 },
      { item: 'steel_weapon', min: 1, max: 1, chance: 0.06 },
      { item: 'steel_helm', min: 1, max: 1, chance: 0.06 },
      { item: 'steel_shield', min: 1, max: 1, chance: 0.05 },
      { item: 'steel_body', min: 1, max: 1, chance: 0.03 },
      { item: 'steel_legs', min: 1, max: 1, chance: 0.04 },
      { item: 'amulet_of_power', min: 1, max: 1, chance: 0.008, rare: true },
    ],
  },
  {
    id: 'dark_wizard', name: 'Dark Wizard', level: 24, hp: 32, att: 22, str: 18, def: 16, maxHit: 5, defBonus: 14, zone: 'crypt', combatStyle: 'magic',
    gp: [40, 120], shape: 'wizard', color: '#3a2a5a',
    drops: [
      { item: 'bones', min: 1, max: 1, chance: 1 },
      { item: 'mystic_gem', min: 1, max: 1, chance: 0.12 },
      { item: 'mithril_weapon', min: 1, max: 1, chance: 0.04 },
      { item: 'mithril_helm', min: 1, max: 1, chance: 0.04 },
      { item: 'mithril_shield', min: 1, max: 1, chance: 0.03 },
      { item: 'mithril_legs', min: 1, max: 1, chance: 0.03 },
      { item: 'mithril_body', min: 1, max: 1, chance: 0.02 },
      { item: 'amulet_of_power', min: 1, max: 1, chance: 0.012, rare: true },
    ],
  },
  {
    id: 'lesser_demon', name: 'Lesser Demon', level: 32, hp: 45, att: 30, str: 28, def: 26, maxHit: 7, defBonus: 30, zone: 'peak', combatStyle: 'magic',
    gp: [80, 260], shape: 'demon', color: '#9a2a1e', scale: 1.25,
    drops: [
      { item: 'bones', min: 2, max: 3, chance: 1 },
      { item: 'ruby', min: 1, max: 1, chance: 0.06 },
      { item: 'adamant_weapon', min: 1, max: 1, chance: 0.04 },
      { item: 'adamant_helm', min: 1, max: 1, chance: 0.04 },
      { item: 'adamant_shield', min: 1, max: 1, chance: 0.03 },
      { item: 'adamant_legs', min: 1, max: 1, chance: 0.03 },
      { item: 'adamant_body', min: 1, max: 1, chance: 0.02 },
      { item: 'rune_med_helm', min: 1, max: 1, chance: 0.015, rare: true },
      { item: 'demon_blade', min: 1, max: 1, chance: 0.01, rare: true },
    ],
  },
  {
    id: 'emberfang', name: 'Emberfang the Wyrm', level: 45, hp: 90, att: 42, str: 40, def: 38, maxHit: 10, defBonus: 45, zone: 'peak', combatStyle: 'melee',
    gp: [600, 1500], shape: 'wyrm', color: '#c2401c', boss: true, scale: 1.9,
    drops: [
      { item: 'bones', min: 5, max: 8, chance: 1 },
      { item: 'ruby', min: 1, max: 3, chance: 0.6 },
      { item: 'wyrm_scale', min: 1, max: 1, chance: 0.25 },
      { item: 'adamant_body', min: 1, max: 1, chance: 0.15 },
      { item: 'rune_weapon', min: 1, max: 1, chance: 0.1 },
      { item: 'rune_helm', min: 1, max: 1, chance: 0.08 },
      { item: 'rune_shield', min: 1, max: 1, chance: 0.06 },
      { item: 'rune_legs', min: 1, max: 1, chance: 0.05 },
      { item: 'rune_body', min: 1, max: 1, chance: 0.04 },
      { item: 'demon_blade', min: 1, max: 1, chance: 0.03, rare: true },
      { item: 'ring_of_fortune', min: 1, max: 1, chance: 0.02, rare: true },
    ],
  },
  // Party Quest bosses (stats are scaled at runtime by the PQ engine).
  { id: 'gatekeeper', name: 'Vault Gatekeeper', level: 20, hp: 60, att: 16, str: 16, def: 14, maxHit: 3, defBonus: 10, zone: 'vault', combatStyle: 'melee', gp: [0, 0], drops: [], shape: 'gatekeeper', color: '#6a7a3a', scale: 1.5 },
  { id: 'war_shaman', name: 'The War Shaman', level: 30, hp: 90, att: 24, str: 22, def: 20, maxHit: 5, defBonus: 18, zone: 'vault', combatStyle: 'magic', gp: [0, 0], drops: [], shape: 'shaman', color: '#3a6a5a', scale: 1.6 },
  { id: 'king_grimgor', name: 'King Grimgor', level: 50, hp: 150, att: 34, str: 32, def: 28, maxHit: 8, defBonus: 26, zone: 'vault', combatStyle: 'melee', gp: [0, 0],
    drops: [{ item: 'ring_of_fortune', min: 1, max: 1, chance: 0.05, rare: true }], shape: 'king', color: '#3f7a2a', boss: true, scale: 2.3 },
];

export const MONSTERS: Record<string, MonsterDef> = Object.fromEntries(MONSTER_LIST.map((m) => [m.id, m]));

export function getMonster(id: string): MonsterDef {
  const m = MONSTERS[id];
  if (!m) throw new Error(`Unknown monster: ${id}`);
  return m;
}

export interface ZoneDef {
  id: ZoneId;
  name: string;
  recommended: number;
  monsters: string[];
  blurb: string;
}

export const ZONES: ZoneDef[] = [
  { id: 'farm', name: 'Oakvale Farm', recommended: 3, monsters: ['chicken', 'giant_rat', 'cow'], blurb: 'Rolling fields beside the old windmill.' },
  { id: 'woods', name: 'Goblin Woods', recommended: 10, monsters: ['goblin', 'goblin_raider'], blurb: 'Campfires flicker between the pines.' },
  { id: 'crypt', name: 'Barrows Crypt', recommended: 20, monsters: ['skeleton', 'dark_wizard'], blurb: 'Something stirs beneath the tombstones.' },
  { id: 'peak', name: 'Ashen Peak', recommended: 32, monsters: ['lesser_demon', 'emberfang'], blurb: 'Lava rivers guard the Wyrm\u2019s lair.' },
];

export const ZONE_MAP: Record<ZoneId, ZoneDef> = Object.fromEntries(ZONES.map((z) => [z.id, z])) as Record<ZoneId, ZoneDef>;
