import { describe, expect, it } from 'vitest';
import { equip, unequip } from '../src/engine/economy.ts';
import { emptyInventory, INVENTORY_SIZE, type Inventory } from '../src/engine/inventory.ts';
import { ARMOUR_SLOTS, EQUIP_SLOTS, getItem, type ArmourSlot } from '../src/engine/items.ts';
import { gearBonuses, newPlayer, type Player } from '../src/engine/player.ts';
import { xpForLevel, type SkillId } from '../src/engine/xp.ts';

/** Bare character (no starter gear / food) with the given levels. */
function player(over: Partial<Player> = {}, levels: Partial<Record<SkillId, number>> = {}): Player {
  const p = newPlayer('Equipper', 0);
  const xp = { ...p.xp };
  for (const [s, l] of Object.entries(levels)) xp[s as SkillId] = xpForLevel(l);
  return { ...p, xp, inventory: emptyInventory(), equipment: {}, ...over };
}

function bag(entries: Record<number, string>): Inventory {
  const inv = emptyInventory();
  for (const [i, id] of Object.entries(entries)) inv[Number(i)] = { id, qty: 1 };
  return inv;
}

/** Every item the player owns (bag + bank + worn), for conservation checks. */
function owned(p: Player): string[] {
  const out: string[] = [];
  for (const s of p.inventory) if (s) for (let i = 0; i < s.qty; i++) out.push(s.id);
  for (const [id, q] of Object.entries(p.bank)) for (let i = 0; i < q; i++) out.push(id);
  for (const slot of EQUIP_SLOTS) if (p.equipment[slot]) out.push(p.equipment[slot]!);
  return out.sort();
}

const BRONZE: Record<ArmourSlot, string> = { weapon: 'bronze_weapon', shield: 'bronze_shield', helm: 'bronze_helm', body: 'bronze_body', legs: 'bronze_legs' };
const IRON: Record<ArmourSlot, string> = { weapon: 'iron_weapon', shield: 'iron_shield', helm: 'iron_helm', body: 'iron_body', legs: 'iron_legs' };

describe('equip / unequip across all five slots', () => {
  it('equips weapon, shield, helm, body and legs from the bag, then unequips them back', () => {
    let p = player({ inventory: bag({ 0: BRONZE.weapon, 3: BRONZE.shield, 7: BRONZE.helm, 12: BRONZE.body, 27: BRONZE.legs }) });
    const before = owned(p);
    for (const [slotIdx, slot] of [[0, 'weapon'], [3, 'shield'], [7, 'helm'], [12, 'body'], [27, 'legs']] as const) {
      const r = equip(p, slotIdx);
      expect(r.ok, r.message).toBe(true);
      expect(r.player.equipment[slot]).toBe(BRONZE[slot]);
      expect(r.player.inventory[slotIdx]).toBeNull();
      p = r.player;
    }
    expect(p.inventory.every((s) => s === null)).toBe(true);
    // Bonuses reflect every worn piece.
    const want = ARMOUR_SLOTS.reduce((b, s) => {
      const bon = getItem(BRONZE[s]).bonuses!;
      return { att: b.att + bon.att, str: b.str + bon.str, def: b.def + bon.def };
    }, { att: 0, str: 0, def: 0 });
    expect(gearBonuses(p)).toEqual(want);
    expect(gearBonuses(p).def).toBeGreaterThan(0);
    expect(owned(p)).toEqual(before);

    for (const slot of ARMOUR_SLOTS) {
      const r = unequip(p, slot);
      expect(r.ok, r.message).toBe(true);
      expect(r.player.equipment[slot]).toBeUndefined();
      expect(r.player.inventory.some((s) => s?.id === BRONZE[slot])).toBe(true);
      p = r.player;
    }
    expect(p.equipment).toEqual({});
    expect(gearBonuses(p)).toEqual({ att: 0, str: 0, def: 0 });
    expect(owned(p)).toEqual(before);
  });

  it('swapping returns the previously worn item to the exact bag slot, for every slot', () => {
    const at: Record<ArmourSlot, number> = { weapon: 2, shield: 5, helm: 9, body: 14, legs: 20 };
    let p = player(
      { inventory: bag(Object.fromEntries(ARMOUR_SLOTS.map((s) => [at[s], IRON[s]]))), equipment: { ...BRONZE } },
      { attack: 5, defence: 5 },
    );
    const before = owned(p);
    for (const slot of ARMOUR_SLOTS) {
      const r = equip(p, at[slot]);
      expect(r.ok, r.message).toBe(true);
      expect(r.player.equipment[slot]).toBe(IRON[slot]);
      expect(r.player.inventory[at[slot]]).toEqual({ id: BRONZE[slot], qty: 1 });
      p = r.player;
    }
    expect(owned(p)).toEqual(before);
  });
});

describe('equip requirements and failures', () => {
  it('rejects gear above the player level with the reason, leaving the save untouched', () => {
    const p = player({ inventory: bag({ 0: 'iron_helm', 1: 'iron_weapon' }) }, { defence: 4, attack: 4 });
    const helm = equip(p, 0);
    expect(helm.ok).toBe(false);
    expect(helm.message).toBe('You need Defence level 5 to equip that.');
    expect(helm.player).toBe(p);
    const sword = equip(p, 1);
    expect(sword.ok).toBe(false);
    expect(sword.message).toMatch(/Attack level 5/);
    expect(sword.player).toBe(p);
  });

  it('accepts the same gear once the level is reached', () => {
    const p = player({ inventory: bag({ 0: 'iron_helm', 1: 'iron_weapon' }) }, { defence: 5, attack: 5 });
    const r1 = equip(p, 0);
    expect(r1.ok).toBe(true);
    expect(equip(r1.player, 1).ok).toBe(true);
  });

  it('pickaxes are tools, not wearable', () => {
    const r = equip(player({ inventory: bag({ 0: 'bronze_pickaxe' }) }), 0);
    expect(r.ok).toBe(false);
    expect(r.player.inventory[0]?.id).toBe('bronze_pickaxe');
  });

  it('unequip is blocked when the bag is full, for every slot, and nothing is lost', () => {
    const full = emptyInventory().map(() => ({ id: 'logs', qty: 1 }));
    expect(full).toHaveLength(INVENTORY_SIZE);
    const p = player({ inventory: full, equipment: { ...BRONZE } });
    for (const slot of ARMOUR_SLOTS) {
      const r = unequip(p, slot);
      expect(r.ok).toBe(false);
      expect(r.message).toBe('Your inventory is full.');
      expect(r.player).toBe(p);
      expect(r.player.equipment[slot]).toBe(BRONZE[slot]);
    }
  });

  it('equipping still works with a full bag (the old item takes the freed slot)', () => {
    const full: Inventory = emptyInventory().map(() => ({ id: 'logs', qty: 1 }));
    full[10] = { id: 'iron_helm', qty: 1 };
    const p = player({ inventory: full, equipment: { helm: 'bronze_helm' } }, { defence: 5 });
    const r = equip(p, 10);
    expect(r.ok).toBe(true);
    expect(r.player.inventory[10]).toEqual({ id: 'bronze_helm', qty: 1 });
    expect(r.player.equipment.helm).toBe('iron_helm');
  });
});
