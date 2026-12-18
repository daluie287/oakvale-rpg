import { describe, expect, it } from 'vitest';
import {
  attackRoll, combatTick, combatTriangleModifier, hitChance, maxHit, monsterDefenceRoll, playerAttackStyle, playerMelee,
  playerOffenceModifier, rangedAttackRoll, rangedMaxHit, rollLoot, startEncounter, type CombatEvent,
} from '../src/engine/combat.ts';
import { buy, equip, SHOP_STOCK } from '../src/engine/economy.ts';
import { addItem, countItem, emptyInventory } from '../src/engine/inventory.ts';
import { EQUIP_SLOTS, getItem, ITEM_LIST } from '../src/engine/items.ts';
import { castEncounterSpell, magicBonus } from '../src/engine/magic.ts';
import { getMonster, MONSTER_LIST, monsterWeakness, ZONES } from '../src/engine/monsters.ts';
import { gearBonuses, newPlayer, playerCombatLevel, rangedBonus, rareDropBonus, sanitizePlayer, type Player } from '../src/engine/player.ts';
import { mulberry32, sequenceRng } from '../src/engine/rng.ts';
import { gather, GEM_CHANCE, gemChance, rollGem } from '../src/engine/skilling.ts';
import { combatLevel, SKILLS, xpForLevel } from '../src/engine/xp.ts';

function archer(ranged: number, bow = 'shortbow', extra: Partial<Player> = {}): Player {
  const p = newPlayer('Archer', 0);
  p.xp.ranged = xpForLevel(ranged);
  p.equipment = { weapon: bow };
  return { ...p, ...extra };
}

const ofKind = <K extends CombatEvent['kind']>(evs: CombatEvent[], kind: K) => evs.filter((e): e is Extract<CombatEvent, { kind: K }> => e.kind === kind);

describe('Ranged skill & combat level', () => {
  it('is the 11th skill', () => {
    expect(SKILLS).toHaveLength(11);
    expect(SKILLS[10]).toBe('ranged');
  });

  it('uses 0.25 × (Def + HP) + 0.325 × max(Att + Str, ⌊Magic × 1.5⌋, ⌊Ranged × 1.5⌋)', () => {
    const f = (a: number, s: number, d: number, h: number, m: number, r: number) =>
      Math.floor(0.25 * (d + h) + 0.325 * Math.max(a + s, Math.floor(m * 1.5), Math.floor(r * 1.5)));
    for (const [a, s, d, h, m, r] of [[1, 1, 1, 10, 1, 1], [1, 1, 1, 10, 1, 60], [40, 40, 40, 40, 40, 40], [99, 99, 99, 99, 99, 99], [1, 1, 30, 30, 1, 99]]) {
      expect(combatLevel(a, s, d, h, m, r)).toBe(f(a, s, d, h, m, r));
    }
    // Old 5-argument calls are unchanged (Ranged defaults to 1).
    expect(combatLevel(30, 1, 1, 10)).toBe(combatLevel(30, 1, 1, 10, 1, 1));
    expect(playerCombatLevel(archer(60))).toBe(f(1, 1, 1, 10, 1, 60));
    expect(playerCombatLevel(archer(60))).toBeGreaterThan(playerCombatLevel(archer(1)));
  });
});

describe('bows', () => {
  const SPEC: [string, string, number, number, number, string][] = [
    ['shortbow', 'Shortbow', 1, 90, 6, '#9c7344'],
    ['oak_bow', 'Oak Bow', 10, 320, 14, '#8a5d34'],
    ['willow_bow', 'Willow Bow', 20, 950, 24, '#6b7a42'],
    ['yew_bow', 'Yew Bow', 30, 2400, 36, '#6d4428'],
    ['magic_bow', 'Magic Bow', 40, 5800, 50, '#2b5f7a'],
  ];
  it.each(SPEC)('%s', (id, name, lvl, value, bonus, color) => {
    expect(getItem(id)).toMatchObject({
      name, kind: 'gear', slot: 'weapon', weaponStyle: 'ranged', req: { skill: 'ranged', level: lvl }, value, rangedBonus: bonus, color, icon: 'bow',
    });
    expect(SHOP_STOCK.find((e) => e.id === id)?.price).toBe(value);
  });

  it('can be bought and equipped only at the Ranged level', () => {
    let p = newPlayer('B', 0);
    p.gp = 10_000;
    const bought = buy(p, 'yew_bow');
    expect(bought.ok).toBe(true);
    p = bought.player;
    const slot = p.inventory.findIndex((s) => s?.id === 'yew_bow');
    expect(equip(p, slot)).toMatchObject({ ok: false, message: 'You need Ranged level 30 to equip that.' });
    p.xp.ranged = xpForLevel(30);
    const r = equip(p, slot);
    expect(r.ok).toBe(true);
    expect(r.player.equipment.weapon).toBe('yew_bow');
    expect(playerAttackStyle(r.player)).toBe('ranged');
    expect(rangedBonus(r.player)).toBe(36);
  });

  it('Ranged max hit and accuracy grow with level and bow', () => {
    expect(rangedMaxHit(archer(40, 'magic_bow'))).toBeGreaterThan(rangedMaxHit(archer(40, 'shortbow')));
    expect(rangedMaxHit(archer(70, 'shortbow'))).toBeGreaterThan(rangedMaxHit(archer(1, 'shortbow')));
    expect(rangedAttackRoll(archer(40, 'magic_bow'))).toBeGreaterThan(rangedAttackRoll(archer(40, 'shortbow')));
  });
});

describe('combat triangle', () => {
  it('every monster has a style; the triangle covers all three corners across the 4 zones', () => {
    for (const m of MONSTER_LIST) expect(['melee', 'ranged', 'magic']).toContain(m.combatStyle);
    const styles = (ids: string[]) => ids.map((id) => getMonster(id).combatStyle);
    expect(styles(['chicken', 'giant_rat', 'cow', 'goblin', 'skeleton', 'emberfang', 'king_grimgor'])).toEqual(Array(7).fill('melee'));
    expect(styles(['dark_wizard', 'lesser_demon', 'war_shaman'])).toEqual(['magic', 'magic', 'magic']);
    expect(getMonster('goblin_raider').combatStyle).toBe('ranged');
    const inZones = new Set(ZONES.flatMap((z) => z.monsters).map((id) => getMonster(id).combatStyle));
    expect([...inZones].sort()).toEqual(['magic', 'melee', 'ranged']);
  });

  it('monsterWeakness: melee → magic, magic → ranged, ranged → melee', () => {
    expect(monsterWeakness('melee')).toBe('magic');
    expect(monsterWeakness('magic')).toBe('ranged');
    expect(monsterWeakness('ranged')).toBe('melee');
  });

  it('Melee > Ranged > Magic > Melee', () => {
    const adv = { accMult: 1.25, dmgMult: 1.2, relation: 'advantage' };
    const dis = { accMult: 0.85, dmgMult: 0.85, relation: 'disadvantage' };
    const neu = { accMult: 1, dmgMult: 1, relation: 'neutral' };
    expect(combatTriangleModifier('melee', 'ranged')).toEqual(adv);
    expect(combatTriangleModifier('ranged', 'magic')).toEqual(adv);
    expect(combatTriangleModifier('magic', 'melee')).toEqual(adv);
    expect(combatTriangleModifier('ranged', 'melee')).toEqual(dis);
    expect(combatTriangleModifier('magic', 'ranged')).toEqual(dis);
    expect(combatTriangleModifier('melee', 'magic')).toEqual(dis);
    for (const s of ['melee', 'ranged', 'magic'] as const) expect(combatTriangleModifier(s, s)).toEqual(neu);
  });

  it('a bow fires Ranged attacks: Ranged + Hitpoints XP, triangle-modified max hit', () => {
    const p = archer(40, 'magic_bow');
    const m = getMonster('dark_wizard'); // magic: weak to ranged
    const r = combatTick(p, startEncounter('dark_wizard'), sequenceRng([0, 0.999]));
    const [hit] = ofKind(r.events, 'hit');
    expect(hit).toMatchObject({ target: 'monster', style: 'ranged', relation: 'advantage' });
    expect(hit.amount).toBe(Math.min(m.hp, Math.floor(rangedMaxHit(p) * 1.2)));
    const xp = ofKind(r.events, 'xp');
    expect(xp.map((e) => e.skill).sort()).toEqual(['hitpoints', 'ranged']);
    expect(xp.find((e) => e.skill === 'ranged')!.amount).toBe(hit.amount * 4);
    expect(r.player.xp.attack).toBe(p.xp.attack);
  });

  it('Ranged is at a disadvantage against melee monsters (lower max hit & accuracy)', () => {
    const p = archer(40, 'magic_bow');
    const m = getMonster('skeleton');
    const r = combatTick(p, startEncounter('skeleton'), sequenceRng([0, 0.999]));
    const [hit] = ofKind(r.events, 'hit');
    expect(hit.relation).toBe('disadvantage');
    expect(hit.amount).toBe(Math.floor(rangedMaxHit(p) * 0.85));
    const mod = playerOffenceModifier(p, m, 'ranged');
    expect(mod.accMult).toBe(0.85);
    // A roll just above the reduced accuracy misses.
    const acc = hitChance(rangedAttackRoll(p), monsterDefenceRoll(m)) * 0.85;
    const miss = combatTick(p, startEncounter('skeleton'), sequenceRng([acc + 1e-9, 0.999, 0.999]));
    expect(ofKind(miss.events, 'hit')[0].amount).toBe(0);
  });

  it('melee swings get the advantage against the ranged Goblin Raider', () => {
    const p = newPlayer('M', 0);
    p.xp.attack = p.xp.strength = xpForLevel(40);
    p.equipment = { weapon: 'rune_weapon' };
    const r = combatTick(p, startEncounter('goblin_raider'), sequenceRng([0, 0.999]));
    const [hit] = ofKind(r.events, 'hit');
    expect(hit).toMatchObject({ style: 'melee', relation: 'advantage' });
    expect(hit.amount).toBe(Math.min(getMonster('goblin_raider').hp, Math.floor(maxHit(playerMelee(p)) * 1.2)));
    expect(hitChance(attackRoll(playerMelee(p)), monsterDefenceRoll(getMonster('goblin_raider')))).toBeLessThan(1);
  });

  it('spells apply the triangle too (strong vs melee, weak vs ranged)', () => {
    const p = newPlayer('Mage', 0);
    p.xp.magic = xpForLevel(40);
    p.mana = 200;
    const vsMelee = castEncounterSpell(p, startEncounter('emberfang'), 'arcane_nova', sequenceRng([0, 0.999]));
    expect(vsMelee.events.find((e) => e.kind === 'hit')).toMatchObject({ style: 'magic', relation: 'advantage', amount: Math.floor(34 * 1.2) });
    const vsRanged = castEncounterSpell(p, startEncounter('goblin_raider'), 'arcane_bolt', sequenceRng([0, 0.999]));
    expect(vsRanged.events.find((e) => e.kind === 'hit')).toMatchObject({ relation: 'disadvantage', amount: Math.floor(6 * 0.85) });
  });

  it('the Slayer Helm adds +15% accuracy & damage only against the task monster', () => {
    const p = archer(40, 'magic_bow');
    p.xp.defence = xpForLevel(20);
    p.equipment.helm = 'slayer_helm';
    const off = playerOffenceModifier(p, getMonster('cow'), 'ranged');
    expect(off).toEqual(combatTriangleModifier('ranged', 'melee'));
    const onTask = { ...p, slayer: { ...p.slayer, active: { monsterId: 'cow', target: 8, killed: 0, rewardGp: 1, rewardXp: 1, rewardPoints: 10 } } };
    const on = playerOffenceModifier(onTask, getMonster('cow'), 'ranged');
    expect(on.accMult).toBeCloseTo(0.85 * 1.15);
    expect(on.dmgMult).toBeCloseTo(0.85 * 1.15);
    // No helm, on task: no bonus.
    const bare = { ...onTask, equipment: { weapon: 'magic_bow' } };
    expect(playerOffenceModifier(bare, getMonster('cow'), 'ranged').dmgMult).toBe(0.85);
  });
});

describe('accessory slot & chase items', () => {
  it('EQUIP_SLOTS has a 6th accessory slot', () => {
    expect(EQUIP_SLOTS).toEqual(['weapon', 'shield', 'helm', 'body', 'legs', 'accessory']);
  });

  it('defines the rare drops with their stats', () => {
    expect(getItem('demon_blade')).toMatchObject({ slot: 'weapon', rare: true, req: { skill: 'attack', level: 35 }, bonuses: { att: 42, str: 46, def: 2 }, value: 12000, color: '#9e2622' });
    expect(getItem('rune_med_helm')).toMatchObject({ slot: 'helm', rare: true, req: { skill: 'defence', level: 40 }, bonuses: { att: 2, str: 2, def: 26 }, value: 6500 });
    expect(getItem('amulet_of_power')).toMatchObject({ slot: 'accessory', rare: true, magicBonus: 8, rangedBonus: 8, value: 9000, icon: 'amulet' });
    expect(getItem('ring_of_fortune')).toMatchObject({ slot: 'accessory', rare: true, rareDropBonus: 0.25, value: 14000, icon: 'ring', desc: '+25% rare drop chance.' });
    for (const id of ['uncut_sapphire', 'uncut_emerald', 'uncut_ruby', 'uncut_diamond']) expect(getItem(id)).toMatchObject({ kind: 'gem', stackable: true, rare: true, icon: 'gem' });
    expect([220, 450, 900, 2000]).toEqual(['uncut_sapphire', 'uncut_emerald', 'uncut_ruby', 'uncut_diamond'].map((id) => getItem(id).value));
  });

  it('accessories equip, add their bonuses and survive a save round-trip', () => {
    let p = newPlayer('A', 0);
    p.inventory = addItem(emptyInventory(), 'amulet_of_power', 1).inv;
    p.equipment = { weapon: 'apprentice_staff' };
    const r = equip(p, 0);
    expect(r.ok).toBe(true);
    p = r.player;
    expect(p.equipment.accessory).toBe('amulet_of_power');
    expect(gearBonuses(p)).toEqual({ att: 2 + 8, str: 2 + 8, def: 8 });
    expect(magicBonus(p)).toBe(6 + 8);
    expect(rangedBonus(p)).toBe(8);
    const back = sanitizePlayer(JSON.parse(JSON.stringify(p)))!;
    expect(back.equipment.accessory).toBe('amulet_of_power');
    // A non-accessory in the accessory slot is dropped by sanitize.
    expect(sanitizePlayer({ ...p, equipment: { accessory: 'bronze_helm' } })!.equipment.accessory).toBeUndefined();
  });

  it('rare drops are on the right monsters, and Ring of Fortune / charm boost only rare chances', () => {
    const rares = (id: string) => getMonster(id).drops.filter((d) => d.rare).map((d) => d.item);
    expect(rares('lesser_demon')).toEqual(expect.arrayContaining(['demon_blade', 'rune_med_helm']));
    expect(rares('emberfang')).toEqual(expect.arrayContaining(['demon_blade', 'ring_of_fortune']));
    expect(rares('dark_wizard')).toContain('amulet_of_power');
    expect(rares('skeleton')).toContain('amulet_of_power');
    expect(rares('king_grimgor')).toContain('ring_of_fortune');
    for (const m of MONSTER_LIST) for (const d of m.drops) if (d.rare) expect(getItem(d.item).rare).toBe(true);

    const p = newPlayer('L', 0);
    expect(rareDropBonus(p)).toBe(0);
    p.equipment = { accessory: 'ring_of_fortune' };
    expect(rareDropBonus(p)).toBe(0.25);
    expect(rareDropBonus({ ...p, slayer: { ...p.slayer, unlockedCharm: true } })).toBe(0.5);

    // demon_blade on Lesser Demon: chance 0.01 → 0.0125 with +25%.
    const m = getMonster('lesser_demon');
    const only = (item: string) => ({ ...m, drops: m.drops.filter((d) => d.item === item) });
    const blade = only('demon_blade');
    expect(rollLoot(blade, sequenceRng([0.011, 0])).items).toEqual([]);
    expect(rollLoot(blade, sequenceRng([0.011, 0]), 0.25).items).toEqual([{ id: 'demon_blade', qty: 1 }]);
    // Non-rare drops are unaffected (ruby stays at 6%).
    expect(rollLoot(only('ruby'), sequenceRng([0.065, 0]), 5).items).toEqual([]);
  });

  it('every item referenced by a drop table exists', () => {
    const ids = new Set(ITEM_LIST.map((i) => i.id));
    for (const m of MONSTER_LIST) for (const d of m.drops) expect(ids.has(d.item), d.item).toBe(true);
  });
});

describe('mining gems', () => {
  const miner = () => {
    const p = newPlayer('Gem', 0);
    p.inventory = addItem(emptyInventory(), 'bronze_pickaxe', 1).inv;
    return p;
  };

  it('~5% base chance, boosted by the Ring of Fortune and the charm', () => {
    const p = miner();
    expect(gemChance(p)).toBeCloseTo(GEM_CHANCE);
    expect(gemChance({ ...p, equipment: { accessory: 'ring_of_fortune' } })).toBeCloseTo(GEM_CHANCE * 1.25);
    expect(gemChance({ ...p, slayer: { ...p.slayer, unlockedCharm: true }, equipment: { accessory: 'ring_of_fortune' } })).toBeCloseTo(GEM_CHANCE * 1.5);
    expect(rollGem(p, sequenceRng([0.06]))).toBeNull();
    expect(rollGem(p, sequenceRng([0.01, 0.1]))).toBe('uncut_sapphire');
    expect(rollGem(p, sequenceRng([0.01, 0.6]))).toBe('uncut_emerald');
    expect(rollGem(p, sequenceRng([0.01, 0.9]))).toBe('uncut_ruby');
    expect(rollGem(p, sequenceRng([0.01, 0.99]))).toBe('uncut_diamond');
  });

  it('a successful mine can add a bonus gem; failed swings never do', () => {
    const p = miner();
    const hit = gather(p, 'copper_rock', sequenceRng([0, 0, 0.97]));
    expect(hit.gem).toBe('uncut_diamond');
    expect(countItem(hit.player.inventory, 'copper_ore')).toBe(1);
    expect(countItem(hit.player.inventory, 'uncut_diamond')).toBe(1);
    expect(hit.message).toContain('Uncut Diamond');
    const miss = gather(p, 'copper_rock', sequenceRng([0.99]));
    expect(miss.success).toBe(false);
    expect(miss.gem).toBeUndefined();
    const plain = gather(p, 'copper_rock', sequenceRng([0, 0.5]));
    expect(plain.gem).toBeUndefined();
  });

  it('the rate over many mines is about 5%', () => {
    const rng = mulberry32(99);
    let p = miner();
    let gems = 0;
    for (let i = 0; i < 4000; i++) {
      const r = gather({ ...p, inventory: addItem(emptyInventory(), 'bronze_pickaxe', 1).inv }, 'copper_rock', rng);
      if (r.gem) gems++;
      p = r.player;
    }
    const mined = p.stats.oresMined;
    expect(gems / mined).toBeGreaterThan(0.03);
    expect(gems / mined).toBeLessThan(0.07);
  });

  it('a gem that does not fit is simply not found (the ore is kept)', () => {
    const p = miner();
    p.inventory = p.inventory.map((s, i) => s ?? (i < 27 ? { id: 'logs', qty: 1 } : null));
    const r = gather(p, 'copper_rock', sequenceRng([0, 0, 0.1]));
    expect(r.success).toBe(true);
    expect(r.gem).toBeUndefined();
    expect(countItem(r.player.inventory, 'copper_ore')).toBe(1);
  });
});
