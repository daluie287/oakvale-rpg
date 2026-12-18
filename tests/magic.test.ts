import { expect, it } from 'vitest';
import {
  SPELLS, canCastSpell, castSpell, combatLevel, getMonster, magicBonus, maxMana, newPlayer,
  playerCombatLevel, regenMana, sanitizePlayer, sequenceRng, xpForLevel,
} from '../src/engine/index.ts';

it.each([1, 2])('migrates v%i and preserves the melee formula', version => {
  const p = sanitizePlayer({ version, name: 'old', xp: { attack: xpForLevel(30) } })!;
  expect(p).toMatchObject({ version: 4, xp: { magic: 0, smithing: 0, ranged: 0 }, quests: {}, mana: 12 });
  expect(playerCombatLevel(p)).toBe(combatLevel(30, 1, 1, 10));
  p.xp.magic = xpForLevel(41);
  expect(playerCombatLevel(p)).toBe(Math.floor(2.75 + 0.325 * 61));
});

it('caps mana after loading equipment and regenerates faster at rest', () => {
  const p = newPlayer('mage');
  p.equipment.weapon = 'apprentice_staff';
  expect(magicBonus(p)).toBe(6);
  expect(maxMana(p)).toBe(17);
  expect(sanitizePlayer({ ...p, mana: 999 })?.mana).toBe(17);
  expect(regenMana(p, true).mana).toBe(13);
  expect(regenMana(p, false).mana).toBe(15);
  expect(regenMana({ ...p, mana: 16 }, false).mana).toBe(17);
});

it.each(SPELLS)('checks costs, damage and XP for $id', spell => {
  const p = newPlayer('mage');
  p.mana = spell.mana;
  expect(canCastSpell(p, spell.id)).toBe(spell.level === 1);
  p.xp.magic = xpForLevel(spell.level);
  const target = getMonster('lesser_demon');
  const r = castSpell(p, target, spell.id, sequenceRng([0, 0.999]));
  expect(r).toMatchObject({ ok: true, damage: spell.baseMax, hit: true, chilledTurns: spell.chillTurns ?? 0, monsterKilled: false });
  expect(r.player.mana).toBe(0);
  expect(r.player.xp.magic).toBe(p.xp.magic + spell.xp);
  expect(r.player.xp.hitpoints).toBeGreaterThan(p.xp.hitpoints);
  expect(r.xpDrops).toHaveLength(2);
  expect(castSpell(r.player, target, spell.id, () => { throw Error(); }).player).toBe(r.player);
});

it('awards cast XP on misses, caps overkill and resolves loot once', () => {
  const p = newPlayer('mage');
  const m = getMonster('chicken');
  const miss = castSpell(p, m, 'arcane_bolt', () => 0.99);
  expect(miss.hit).toBe(false);
  expect(miss.xpDrops).toHaveLength(1);
  const kill = castSpell(miss.player, m, 'arcane_bolt', sequenceRng([0, 0.99]));
  expect(kill).toMatchObject({ monsterKilled: true, damage: 3, monsterHp: 0 });
  expect(kill.levelUps[0].skill).toBe('magic');
  expect(kill.player.stats.kills.chicken).toBe(1);
  expect(kill.player.gp).toBe(p.gp + kill.loot!.gp);
  expect(castSpell(kill.player, { ...m, hp: 0 }, 'arcane_bolt', () => 0).ok).toBe(false);
});
