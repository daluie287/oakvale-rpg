// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyLevel40Boost, applyLevelBoost, applyV4Boost, BOOST40_LEVEL, BOOST_LEVEL, boostRequested, isBoostAccount, maybeBoost, stripBoostParam, V4_BOOST_ITEM,
} from '../src/engine/boost.ts';
import { addItem, MAX_SAFE_QUANTITY } from '../src/engine/inventory.ts';
import { level, maxHp, newPlayer, sanitizePlayer, type Player } from '../src/engine/player.ts';
import { SKILLS, xpForLevel } from '../src/engine/xp.ts';
import { enterGame } from '../src/lib/enterGame.ts';
import { loadAccounts, loadGuest, loadServerBackup } from '../src/lib/storage.ts';

/** A lived-in save: some progress, gold, bag, bank and worn gear, hurt. */
function veteran(name = 'daluie'): Player {
  const p = newPlayer(name, 1000);
  p.xp = { ...p.xp, attack: xpForLevel(7), defence: xpForLevel(3), mining: xpForLevel(35), hitpoints: xpForLevel(12) };
  p.hp = 4;
  p.gp = 12_345;
  p.inventory = addItem(addItem(p.inventory, 'iron_pickaxe', 1).inv, 'logs', 2).inv;
  p.bank = { trout: 40, iron_helm: 1 };
  p.equipment = { weapon: 'iron_weapon', shield: 'bronze_shield', helm: 'bronze_helm' };
  return p;
}

describe('Level 20 boost', () => {
  it.each(['daluie', 'Daluie', ' DALUIE ', 'DaLuIe'])('recognises %j', (name) => {
    expect(isBoostAccount(name)).toBe(true);
    const r = maybeBoost(veteran(name), name);
    expect(r.applied).toBe(true);
    for (const s of SKILLS) expect(level(r.player, s), s).toBeGreaterThanOrEqual(BOOST_LEVEL);
    expect(r.player.flags?.boost40).toBe(true);
  });

  it('raises all 9 skills to exactly level 20 when lower, never lowers higher skills', () => {
    const p = veteran();
    const r = applyLevelBoost(p);
    expect(SKILLS).toHaveLength(11);
    for (const s of SKILLS) {
      if (s === 'mining') {
        expect(r.player.xp.mining).toBe(p.xp.mining);
        expect(level(r.player, 'mining')).toBe(35);
      } else {
        expect(r.player.xp[s], s).toBe(xpForLevel(BOOST_LEVEL));
        expect(level(r.player, s), s).toBe(BOOST_LEVEL);
      }
    }
  });

  it('fills HP to the new max (= Hitpoints level)', () => {
    const r = applyLevelBoost(veteran());
    expect(maxHp(r.player)).toBe(20);
    expect(r.player.hp).toBe(20);
  });

  it('keeps GP, inventory, bank and equipment exactly as they were', () => {
    const p = veteran();
    const r = applyLevelBoost(p);
    expect(r.player.gp).toBe(p.gp);
    expect(r.player.inventory).toEqual(p.inventory);
    expect(r.player.bank).toEqual(p.bank);
    expect(r.player.equipment).toEqual(p.equipment);
    expect(r.player.stats).toEqual(p.stats);
    expect(r.player.name).toBe(p.name);
  });

  it('does not mutate its input', () => {
    const p = veteran();
    const snapshot = JSON.parse(JSON.stringify(p));
    applyLevelBoost(p);
    expect(p).toEqual(snapshot);
  });

  it('is idempotent: once applied, later loads change nothing (even after normal levelling)', () => {
    const once = applyLevelBoost(veteran()).player;
    const twice = maybeBoost(once, 'other', '?boost=20');
    expect(twice.applied).toBe(false);
    expect(twice.player).toBe(once);
    // Normal play afterwards: lose HP, gain XP — a reload must not refill / touch anything.
    const played = { ...once, hp: 3, xp: { ...once.xp, attack: once.xp.attack + 500 } };
    const reload = maybeBoost(sanitizePlayer(JSON.parse(JSON.stringify(played)))!, 'other', '?boost=20');
    expect(reload.applied).toBe(false);
    expect(reload.player.hp).toBe(3);
    expect(reload.player.xp.attack).toBe(played.xp.attack);
  });

  it('does not affect other usernames', () => {
    for (const name of ['David', 'daluie2', 'dal uie', 'Guest', '']) {
      const p = veteran(name);
      const r = maybeBoost(p, name);
      expect(r.applied, name).toBe(false);
      expect(r.player).toBe(p);
    }
  });

  it('?boost=20 boosts any account, once', () => {
    expect(boostRequested('?boost=20')).toBe(true);
    expect(boostRequested('?x=1&boost=20')).toBe(true);
    expect(boostRequested('?boost=99')).toBe(false);
    expect(boostRequested('')).toBe(false);
    const p = veteran('SomeoneElse');
    const r = maybeBoost(p, 'SomeoneElse', '?boost=20');
    expect(r.applied).toBe(true);
    for (const s of SKILLS) expect(level(r.player, s)).toBeGreaterThanOrEqual(20);
    expect(maybeBoost(r.player, 'SomeoneElse', '?boost=20').applied).toBe(false);
    expect(stripBoostParam('?boost=20')).toBe('');
    expect(stripBoostParam('?a=1&boost=20&b=2')).toBe('?a=1&b=2');
  });

  it('the flag survives sanitize / save round-trips (local JSON and server PUT path)', () => {
    const boosted = applyLevelBoost(veteran()).player;
    const round = sanitizePlayer(JSON.parse(JSON.stringify(boosted)))!;
    expect(round.flags?.boost20).toBe(true);
    expect(round.equipment).toEqual(boosted.equipment);
    expect(round.hp).toBe(20);
    expect(maybeBoost(round, 'other', '?boost=20').applied).toBe(false);
    // Saves without flags (v1/v2 before this change) sanitize to "not boosted"; junk is ignored.
    expect(sanitizePlayer(JSON.parse(JSON.stringify(veteran())))!.flags?.boost20).toBeUndefined();
    expect(sanitizePlayer({ ...veteran(), flags: { boost20: 'yes' } })!.flags?.boost20).toBeUndefined();
  });

  it('meets gear requirements so sanitize keeps level-20 gear worn after the boost', () => {
    const p = { ...veteran(), equipment: { helm: 'mithril_helm' } };
    // Not boosted: sanitize unequips Mithril (needs Defence 20) into the bag.
    expect(sanitizePlayer(JSON.parse(JSON.stringify(p)))!.equipment.helm).toBeUndefined();
    const boosted = applyLevelBoost(p).player;
    expect(sanitizePlayer(JSON.parse(JSON.stringify(boosted)))!.equipment.helm).toBe('mithril_helm');
  });
});

describe('enterGame (boot path)', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('boosts daluie on load and persists it to localStorage immediately', () => {
    localStorage.setItem('oakvale.accounts.v1', JSON.stringify({ daluie: { display: 'Daluie', salt: 's', hash: 'h', save: veteran('Daluie'), updatedAt: 1 } }));
    const boot = enterGame({ mode: 'local', username: 'Daluie', guest: false }, veteran('Daluie'));
    expect(boot.boosted).toBe(true);
    expect(level(boot.player, 'attack')).toBe(40);
    const stored = sanitizePlayer(loadAccounts().daluie.save)!;
    expect(stored.flags?.boost40).toBe(true);
    expect(level(stored, 'defence')).toBe(40);
    expect(stored.gp).toBe(12_345);
    // Next load: no re-apply.
    expect(enterGame({ mode: 'local', username: 'Daluie', guest: false }, stored).boosted).toBe(false);
  });

  it('server mode writes the offline backup (Game then uploads via the save scheduler)', () => {
    const boot = enterGame({ mode: 'server', username: 'daluie', token: 't', serverUrl: '' }, veteran());
    expect(boot.boosted).toBe(true);
    expect(loadServerBackup('daluie')?.flags?.boost40).toBe(true);
    expect(boot.player.updatedAt).toBeGreaterThan(veteran().updatedAt);
  });

  it('?boost=20 works for a guest and is removed from the URL', () => {
    history.replaceState(null, '', '/?boost=20#top');
    const boot = enterGame({ mode: 'local', username: 'Guest', guest: true }, newPlayer('Guest'));
    expect(boot.boosted).toBe(true);
    expect(loadGuest().flags?.boost20).toBe(true);
    expect(location.search).toBe('');
    expect(location.hash).toBe('#top');
  });

  it('leaves other accounts alone without the param', () => {
    const p = veteran('Other');
    const boot = enterGame({ mode: 'local', username: 'Other', guest: false }, p);
    expect(boot.boosted).toBe(false);
    expect(boot.player).toBe(p);
    expect(localStorage.length).toBe(0);
  });
});

it('upgrades a prior boost once, banking displaced equipment when full', () => {
  const p = applyLevelBoost(veteran()).player;
  p.inventory.fill({ id: 'bread', qty: 1 });
  p.xp.magic = xpForLevel(60);
  p.quests.oakvale_stew = { completed: false, counts: [1] };
  const snapshot = structuredClone(p);
  const r = maybeBoost(p, 'other', '?boost=40').player;
  expect(p).toEqual(snapshot);
  expect(r).toMatchObject({ hp: 40, mana: 130, gp: p.gp, inventory: p.inventory, quests: p.quests,
    flags: { boost20: true, boost40: true }, bank: { ...p.bank, runic_staff: 1 } });
  expect(r.xp.magic).toBe(p.xp.magic);
  for (const id of Object.values(p.equipment)) expect(r.bank[id]).toBe((p.bank[id] ?? 0) + 1);
  expect(r.equipment).toEqual({ weapon: 'rune_weapon', shield: 'rune_shield', helm: 'rune_helm', legs: 'rune_legs', body: 'rune_body' });
  expect(maybeBoost(sanitizePlayer(r)!, ' DALUIE ').applied).toBe(false);
});

it('moves an equipped Runic Staff into the bag exactly once', () => {
  const p = veteran();
  p.equipment.weapon = 'runic_staff';
  const r = maybeBoost(p, 'daluie').player;
  expect(r.inventory.filter(s => s?.id === 'runic_staff')).toHaveLength(1);
  expect(r.bank.runic_staff).toBeUndefined();
});

it('keeps an existing Rune piece and banked staff without granting duplicates', () => {
  const p = veteran();
  p.bank.runic_staff = 1;
  p.equipment.body = 'rune_body';
  const r = maybeBoost(p, 'daluie').player;
  expect(r.inventory.some(s => s?.id === 'rune_body' || s?.id === 'runic_staff')).toBe(false);
  expect(r.bank).toEqual(p.bank);
});

it('rolls back the entire boost if displaced gear cannot be stored', () => {
  const p = veteran();
  p.inventory.fill({ id: 'bread', qty: 1 });
  p.bank.bronze_shield = MAX_SAFE_QUANTITY;
  const r = maybeBoost(p, 'daluie');
  expect(r.applied).toBe(false);
  expect(r.player).toBe(p);
  expect(p.equipment.weapon).toBe('iron_weapon');
});

describe('v4 Level 40 boost (boost40v4)', () => {
  const bows = (p: Player) =>
    p.inventory.filter((s) => s?.id === 'magic_bow').length + (p.bank.magic_bow ?? 0) + (p.equipment.weapon === 'magic_bow' ? 1 : 0);

  it('runs for daluie even after the v3 boost40: Smithing & Ranged to 40, Magic Bow, full HP & Mana', () => {
    const v3 = applyLevel40Boost(veteran()).player;
    v3.hp = 3;
    v3.mana = 0;
    v3.quests.oakvale_stew = { completed: true, counts: [2] };
    expect(v3.flags).toEqual({ boost40: true });
    expect(level(v3, 'smithing')).toBe(BOOST40_LEVEL); // v3 boost already covers every skill in SKILLS
    const before = structuredClone(v3);
    v3.xp.smithing = 0; // a v3 save migrated to v4: new skills start at 0 XP
    v3.xp.ranged = 0;
    const r = maybeBoost(v3, 'daluie');
    expect(r.applied).toBe(true);
    expect(V4_BOOST_ITEM).toBe('magic_bow');
    for (const s of SKILLS) expect(level(r.player, s), s).toBeGreaterThanOrEqual(BOOST40_LEVEL);
    expect(level(r.player, 'smithing')).toBe(40);
    expect(level(r.player, 'ranged')).toBe(40);
    expect(bows(r.player)).toBe(1);
    expect(r.player.inventory.some((s) => s?.id === 'magic_bow')).toBe(true);
    expect(r.player.hp).toBe(maxHp(r.player));
    expect(r.player.mana).toBeGreaterThan(0);
    expect(r.player.flags).toEqual({ boost40: true, boost40v4: true });
    // Existing progress preserved, v3 gear untouched (not re-applied).
    expect(r.player.gp).toBe(before.gp);
    expect(r.player.equipment).toEqual(before.equipment);
    expect(r.player.bank).toEqual(before.bank);
    expect(r.player.quests).toEqual(v3.quests);
    // Idempotent.
    expect(maybeBoost(r.player, 'daluie')).toEqual({ player: r.player, applied: false });
    expect(maybeBoost(sanitizePlayer(JSON.parse(JSON.stringify(r.player)))!, 'DALUIE').applied).toBe(false);
  });

  it('a fresh account gets the v3 Rune set + Runic Staff as well', () => {
    const r = applyV4Boost(veteran());
    expect(r.applied).toBe(true);
    expect(r.player.equipment).toMatchObject({ weapon: 'rune_weapon', shield: 'rune_shield', helm: 'rune_helm', body: 'rune_body', legs: 'rune_legs' });
    expect(r.player.equipment.accessory).toBeUndefined();
    expect(r.player.inventory.some((s) => s?.id === 'runic_staff')).toBe(true);
    expect(bows(r.player)).toBe(1);
    expect(r.player.flags).toMatchObject({ boost40: true, boost40v4: true });
    for (const s of SKILLS) expect(level(r.player, s)).toBeGreaterThanOrEqual(40);
  });

  it('never grants a second Magic Bow (bag, bank or worn)', () => {
    for (const where of ['bag', 'bank', 'worn'] as const) {
      const p = applyLevel40Boost(veteran()).player;
      if (where === 'bag') p.inventory = addItem(p.inventory, 'magic_bow', 1).inv;
      if (where === 'bank') p.bank = { ...p.bank, magic_bow: 1 };
      if (where === 'worn') p.equipment = { ...p.equipment, weapon: 'magic_bow' };
      const r = applyV4Boost(p);
      expect(r.applied, where).toBe(true);
      expect(bows(r.player), where).toBe(1);
    }
  });

  it('banks the bow when the bag is full, and rolls back if it fits nowhere', () => {
    const p = applyLevel40Boost(veteran()).player;
    p.inventory = p.inventory.map(() => ({ id: 'bread', qty: 1 }));
    const r = applyV4Boost(p);
    expect(r.applied).toBe(true);
    expect(r.player.bank.magic_bow).toBe(1);
    expect(r.player.inventory).toEqual(p.inventory);

  });

  it('rolls back entirely when the v3 part cannot store displaced gear (fresh account, bag & bank full)', () => {
    const p = veteran();
    p.inventory.fill({ id: 'bread', qty: 1 });
    p.bank.bronze_shield = MAX_SAFE_QUANTITY;
    const r = applyV4Boost(p);
    expect(r).toEqual({ player: p, applied: false });
    expect(p.flags).toBeUndefined();
  });

  it('?boost=40 applies it to any account; other accounts without the param are left alone', () => {
    const p = veteran('Someone');
    expect(maybeBoost(p, 'Someone').applied).toBe(false);
    const r = maybeBoost(p, 'Someone', '?boost=40');
    expect(r.applied).toBe(true);
    expect(r.player.flags?.boost40v4).toBe(true);
    expect(bows(r.player)).toBe(1);
  });

  it('enterGame upgrades a v3-boosted daluie save on load', () => {
    localStorage.clear();
    const v3 = applyLevel40Boost(veteran('Daluie')).player;
    const legacy = sanitizePlayer({ ...JSON.parse(JSON.stringify(v3)), version: 3, xp: { ...v3.xp, smithing: undefined, ranged: undefined } })!;
    expect(legacy.xp.ranged).toBe(0);
    expect(legacy.flags).toEqual({ boost40: true });
    const boot = enterGame({ mode: 'local', username: 'Daluie', guest: false }, legacy);
    expect(boot.boosted).toBe(true);
    expect(level(boot.player, 'ranged')).toBe(40);
    expect(boot.player.flags?.boost40v4).toBe(true);
    expect(enterGame({ mode: 'local', username: 'Daluie', guest: false }, boot.player).boosted).toBe(false);
  });
});
