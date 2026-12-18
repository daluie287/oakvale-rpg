import { describe, expect, it } from 'vitest';
import { combatTick, startEncounter, type CombatEvent } from '../src/engine/combat.ts';
import { MAX_SAFE_QUANTITY } from '../src/engine/inventory.ts';
import { getItem } from '../src/engine/items.ts';
import { castEncounterSpell } from '../src/engine/magic.ts';
import { getMonster } from '../src/engine/monsters.ts';
import { MAX_XP, newPlayer, playerCombatLevel, sanitizePlayer, type Player } from '../src/engine/player.ts';
import { NPCS } from '../src/engine/questData.ts';
import { mulberry32, sequenceRng } from '../src/engine/rng.ts';
import {
  assignSlayerTask, buySlayerReward, defaultSlayerState, lowestSkill, recordSlayerKill, SLAYER_MAX_KILLS, SLAYER_MIN_KILLS,
  SLAYER_SHOP, slayerPointsFor, slayerPool, slayerTaskRewards, XP_LAMP_XP, type SlayerTask,
} from '../src/engine/slayer.ts';
import { xpForLevel } from '../src/engine/xp.ts';
import { findTriggeredGate, getZoneNpcs, isWalkable, navFor, npcTalkPoint, PLAYER_HOME } from '../src/world/navigation.ts';

/** A fighter at roughly the given combat level (Att/Str/Def/HP all at `lvl`). */
function fighter(lvl: number): Player {
  const p = newPlayer('Slayer', 0);
  for (const s of ['attack', 'strength', 'defence', 'hitpoints'] as const) p.xp[s] = Math.max(p.xp[s], xpForLevel(lvl));
  p.hp = Math.max(10, lvl);
  return p;
}

const task = (over: Partial<SlayerTask> = {}): SlayerTask => ({
  monsterId: 'cow', target: 6, killed: 0, rewardGp: 500, rewardXp: 300, rewardPoints: 10, ...over,
});

describe('Slayer state', () => {
  it('new players start with no task and 0 points; old saves migrate to the default', () => {
    expect(newPlayer('N').slayer).toEqual(defaultSlayerState());
    expect(sanitizePlayer({ version: 3, name: 'Old', xp: {} })!.slayer).toEqual({ active: null, points: 0, streak: 0, completed: 0 });
  });

  it('sanitizes junk and keeps valid progress', () => {
    const s = sanitizePlayer({
      name: 'S', xp: {},
      slayer: { active: { monsterId: 'goblin', target: 9, killed: 4, rewardGp: 100, rewardXp: 50, rewardPoints: 12 }, points: 37.9, streak: 3, completed: 5, unlockedCharm: true },
    })!;
    expect(s.slayer).toEqual({ active: { monsterId: 'goblin', target: 9, killed: 4, ...slayerTaskRewards('goblin', 9, 3) }, points: 37, streak: 3, completed: 5, unlockedCharm: true });
    const junk = sanitizePlayer({ name: 'J', xp: {}, slayer: { active: { monsterId: '__proto__', target: 5 }, points: -5, streak: 'x', unlockedCharm: 'yes' } })!;
    expect(junk.slayer).toEqual(defaultSlayerState());
    const over = sanitizePlayer({ name: 'O', xp: {}, slayer: { active: { monsterId: 'cow', target: 6, killed: 99 } } })!;
    expect(over.slayer.active!.killed).toBe(5); // never stored as already complete
  });

  it('regression: never trusts saved task rewards — clamps the size and recomputes them from the monster & streak', () => {
    const forged = sanitizePlayer({
      name: 'F', xp: {},
      slayer: { streak: 2, active: { monsterId: 'cow', target: 1000, killed: 3, rewardGp: 9_999_999, rewardXp: 9_999_999, rewardPoints: 1000 } },
    })!;
    const cow = getMonster('cow');
    expect(forged.slayer.active).toEqual({
      monsterId: 'cow', target: SLAYER_MAX_KILLS, killed: 3,
      rewardGp: SLAYER_MAX_KILLS * (cow.gp[1] + cow.level * 5), rewardXp: SLAYER_MAX_KILLS * cow.hp * 3, rewardPoints: slayerPointsFor(2),
    });
    // Too-small tasks are raised to the minimum; rewards follow the clamped size.
    const tiny = sanitizePlayer({ name: 'T', xp: {}, slayer: { active: { monsterId: 'goblin', target: 1, rewardGp: 1e7, rewardPoints: 999 } } })!;
    expect(tiny.slayer.active).toEqual({ monsterId: 'goblin', target: SLAYER_MIN_KILLS, killed: 0, ...slayerTaskRewards('goblin', SLAYER_MIN_KILLS, 0) });
    // Monsters Thorne never assigns (bosses) are dropped.
    const boss = sanitizePlayer({ name: 'B', xp: {}, slayer: { active: { monsterId: 'king_grimgor', target: 6 } } })!;
    expect(boss.slayer.active).toBeNull();
    // A real assignment survives a save round-trip unchanged.
    const p = { ...fighter(25), slayer: { ...defaultSlayerState(), streak: 4 } };
    const assigned = assignSlayerTask(p, mulberry32(3)).player;
    expect(sanitizePlayer(JSON.parse(JSON.stringify(assigned)))!.slayer).toEqual(assigned.slayer);
  });
});

describe('assignSlayerTask', () => {
  it('scales the pool with combat level', () => {
    expect(slayerPool(3)).toEqual(['chicken', 'giant_rat', 'cow']);
    expect(slayerPool(10)).toEqual(['goblin', 'goblin_raider']);
    expect(slayerPool(20)).toEqual(['skeleton', 'dark_wizard']);
    expect(slayerPool(32)).toEqual(['lesser_demon']);
    expect(slayerPool(99)).toEqual(['lesser_demon']);
  });

  it.each([1, 12, 25, 40])('assigns a level-appropriate monster with 6-14 kills (fighter %i)', (lvl) => {
    const rng = mulberry32(lvl);
    const p = fighter(lvl);
    const pool = slayerPool(playerCombatLevel(p));
    for (let i = 0; i < 50; i++) {
      const r = assignSlayerTask(p, rng);
      expect(r.ok).toBe(true);
      const t = r.player.slayer.active!;
      expect(pool).toContain(t.monsterId);
      expect(t.target).toBeGreaterThanOrEqual(SLAYER_MIN_KILLS);
      expect(t.target).toBeLessThanOrEqual(SLAYER_MAX_KILLS);
      expect(t.killed).toBe(0);
      expect(t.rewardPoints).toBe(10);
      expect(t.rewardGp).toBeGreaterThan(0);
      expect(t.rewardXp).toBeGreaterThan(0);
      expect(r.task).toEqual(t);
      expect(r.message).toContain(getMonster(t.monsterId).name);
    }
  });

  it('only one task at a time', () => {
    const p = assignSlayerTask(fighter(5), sequenceRng([0, 0])).player;
    const again = assignSlayerTask(p, sequenceRng([0.9, 0.9]));
    expect(again.ok).toBe(false);
    expect(again.player).toBe(p);
    expect(again.message).toMatch(/Finish your current task/);
  });

  it('rewardPoints scale with the streak: 10 + min(streak × 2, 20)', () => {
    expect([0, 1, 5, 10, 50].map(slayerPointsFor)).toEqual([10, 12, 20, 30, 30]);
    const p = { ...fighter(5), slayer: { ...defaultSlayerState(), streak: 4 } };
    expect(assignSlayerTask(p, sequenceRng([0, 0])).task!.rewardPoints).toBe(18);
  });
});

describe('recordSlayerKill', () => {
  it('counts only the task monster, then completes with XP, GP, points and streak', () => {
    let p: Player = { ...fighter(5), gp: 100, slayer: { ...defaultSlayerState(), active: task({ target: 2 }) } };
    expect(recordSlayerKill(p, 'chicken')).toMatchObject({ progressed: false, completed: null });
    expect(recordSlayerKill(p, 'chicken').player).toBe(p);
    const first = recordSlayerKill(p, 'cow');
    expect(first).toMatchObject({ progressed: true, completed: null });
    expect(first.player.slayer.active!.killed).toBe(1);
    p = first.player;
    const done = recordSlayerKill(p, 'cow');
    expect(done.completed).toMatchObject({ monsterId: 'cow', killed: 2, target: 2 });
    expect(done.player.slayer).toEqual({ active: null, points: 10, streak: 1, completed: 1 });
    expect(done.player.gp).toBe(600);
    expect(done.player.xp.attack).toBe(p.xp.attack + 300); // accurate style → Attack
    expect(done.player.xp.hitpoints).toBe(p.xp.hitpoints + 100);
    expect(done.xp).toEqual([{ skill: 'attack', amount: 300 }, { skill: 'hitpoints', amount: 100 }]);
    // No task: nothing happens.
    expect(recordSlayerKill(done.player, 'cow').progressed).toBe(false);
  });

  it('bonus XP goes to Ranged when a bow is wielded', () => {
    const p: Player = { ...fighter(5), equipment: { weapon: 'shortbow' }, slayer: { ...defaultSlayerState(), active: task({ target: 1 }) } };
    expect(recordSlayerKill(p, 'cow').xp[0]).toEqual({ skill: 'ranged', amount: 300 });
  });

  it('kills from combat ticks and spells both count (with a slayer event)', () => {
    const p: Player = { ...fighter(60), equipment: { weapon: 'rune_weapon' }, slayer: { ...defaultSlayerState(), active: task({ monsterId: 'chicken', target: 2 }) } };
    const r1 = combatTick(p, startEncounter('chicken'), sequenceRng([0, 0.999]));
    expect(r1.encounter.status).toBe('won');
    const ev1 = r1.events.find((e): e is Extract<CombatEvent, { kind: 'slayer' }> => e.kind === 'slayer');
    expect(ev1).toEqual({ kind: 'slayer', monsterId: 'chicken', killed: 1, target: 2, completed: false, points: 0, gp: 0 });
    const mage = { ...r1.player, mana: 100 };
    mage.xp = { ...mage.xp, magic: xpForLevel(40) };
    const r2 = castEncounterSpell(mage, startEncounter('chicken'), 'arcane_nova', sequenceRng([0, 0.999]));
    expect(r2.monsterKilled).toBe(true);
    const ev2 = r2.events.find((e) => e.kind === 'slayer');
    expect(ev2).toMatchObject({ completed: true, killed: 2, target: 2, points: 10, gp: 500 });
    expect(r2.player.slayer.points).toBe(10);
    expect(r2.player.slayer.active).toBeNull();
    expect(r2.events.some((e) => e.kind === 'xp' && e.skill === 'hitpoints' && e.amount === 100)).toBe(true);
  });
});

describe('Slayer reward shop', () => {
  const rich = (points: number, extra: Partial<Player> = {}): Player => ({ ...fighter(20), slayer: { ...defaultSlayerState(), points }, ...extra });

  it('lists the helm (35), lamp (20) and charm (40)', () => {
    expect(SLAYER_SHOP.map((r) => [r.id, r.cost])).toEqual([['slayer_helm', 35], ['xp_lamp', 20], ['rare_drop_charm', 40]]);
    expect(getItem('slayer_helm')).toMatchObject({
      slot: 'helm', req: { skill: 'defence', level: 20 }, bonuses: { att: 6, str: 6, def: 18 }, magicBonus: 8, rangedBonus: 8, onTaskBonus: 0.15, color: '#5c2028', rare: true,
    });
  });

  it('needs enough points and never changes the player on failure', () => {
    const p = rich(34);
    const r = buySlayerReward(p, 'slayer_helm');
    expect(r).toMatchObject({ ok: false, message: 'You need 35 Slayer Points.' });
    expect(r.player).toBe(p);
    expect(buySlayerReward(p, 'nope').ok).toBe(false);
    expect(buySlayerReward(p, '__proto__').ok).toBe(false);
  });

  it('Slayer Helm goes to the bag, else the bank; points only spent if delivered', () => {
    const bag = buySlayerReward(rich(50), 'slayer_helm');
    expect(bag.ok).toBe(true);
    expect(bag.player.slayer.points).toBe(15);
    expect(bag.player.inventory.filter((s) => s?.id === 'slayer_helm')).toHaveLength(1);

    const full = rich(50);
    full.inventory = full.inventory.map(() => ({ id: 'logs', qty: 1 }));
    const banked = buySlayerReward(full, 'slayer_helm');
    expect(banked.ok).toBe(true);
    expect(banked.player.bank.slayer_helm).toBe(1);

    const nowhere = { ...full, bank: { slayer_helm: MAX_SAFE_QUANTITY } };
    const fail = buySlayerReward(nowhere, 'slayer_helm');
    expect(fail.ok).toBe(false);
    expect(fail.player).toBe(nowhere);
  });

  it('XP lamp: +1,500 XP to the lowest skill or a chosen one', () => {
    const p = rich(40);
    expect(lowestSkill(p)).toBe('woodcutting');
    const r = buySlayerReward(p, 'xp_lamp');
    expect(r.ok).toBe(true);
    expect(r.player.xp.woodcutting).toBe(XP_LAMP_XP);
    expect(r.player.slayer.points).toBe(20);
    expect(r.levelUp).toMatchObject({ skill: 'woodcutting' });
    const chosen = buySlayerReward(p, 'xp_lamp', 'smithing');
    expect(chosen.player.xp.smithing).toBe(XP_LAMP_XP);
    expect(chosen.player.xp.woodcutting).toBe(0);
  });

  it('regression: XP lamp is refused (points kept) when the skill can\u2019t take the full 1,500 XP', () => {
    const p = rich(40);
    p.xp = { ...p.xp, smithing: MAX_XP - XP_LAMP_XP + 1 };
    const r = buySlayerReward(p, 'xp_lamp', 'smithing');
    expect(r.ok).toBe(false);
    expect(r.player).toBe(p);
    expect(r.player.slayer.points).toBe(40);
    const capped = { ...p, xp: { ...p.xp, smithing: MAX_XP } };
    expect(buySlayerReward(capped, 'xp_lamp', 'smithing')).toMatchObject({ ok: false, player: capped });
    // Exactly enough room still works.
    const room = { ...p, xp: { ...p.xp, smithing: MAX_XP - XP_LAMP_XP } };
    const ok = buySlayerReward(room, 'xp_lamp', 'smithing');
    expect(ok.ok).toBe(true);
    expect(ok.player.xp.smithing).toBe(MAX_XP);
    expect(ok.player.slayer.points).toBe(20);
  });

  it('Rare Drop Charm is permanent and can only be bought once', () => {
    const r = buySlayerReward(rich(100), 'rare_drop_charm');
    expect(r.ok).toBe(true);
    expect(r.player.slayer).toMatchObject({ points: 60, unlockedCharm: true });
    const again = buySlayerReward(r.player, 'rare_drop_charm');
    expect(again.ok).toBe(false);
    expect(again.player.slayer.points).toBe(60);
    expect(sanitizePlayer(JSON.parse(JSON.stringify(r.player)))!.slayer.unlockedCharm).toBe(true);
  });

  it('anti-dupe: random purchases never mint points or items', () => {
    const rng = mulberry32(7);
    let p = rich(1000);
    let spent = 0;
    let helms = 0;
    for (let i = 0; i < 300; i++) {
      const id = SLAYER_SHOP[Math.floor(rng() * SLAYER_SHOP.length)].id;
      const r = buySlayerReward(p, id);
      if (r.ok) {
        spent += SLAYER_SHOP.find((x) => x.id === id)!.cost;
        if (id === 'slayer_helm') helms++;
      } else expect(r.player).toBe(p);
      p = r.player;
      expect(p.slayer.points).toBe(1000 - spent);
      expect(p.slayer.points).toBeGreaterThanOrEqual(0);
    }
    const owned = p.inventory.filter((s) => s?.id === 'slayer_helm').length + (p.bank.slayer_helm ?? 0);
    expect(owned).toBe(helms);
  });
});

describe('Master Thorne', () => {
  it('is an NPC standing on walkable ground in Oakvale Farm, clear of gates and other NPCs', () => {
    expect(NPCS.master_thorne).toMatchObject({ name: 'Master Thorne', title: 'Slayer Master' });
    const farm = getZoneNpcs('farm');
    const thorne = farm.find((n) => n.npcId === 'master_thorne')!;
    expect(thorne).toBeDefined();
    const nav = navFor('farm');
    expect(isWalkable(nav, thorne.pos)).toBe(true);
    expect(isWalkable(nav, npcTalkPoint(thorne, PLAYER_HOME))).toBe(true);
    expect(findTriggeredGate('farm', thorne.pos)).toBeUndefined();
    for (const other of farm) {
      if (other === thorne) continue;
      expect(Math.hypot(other.pos.x - thorne.pos.x, other.pos.z - thorne.pos.z)).toBeGreaterThan(2);
    }
    for (const b of nav.blockers) expect(Math.hypot(b.x - thorne.pos.x, b.z - thorne.pos.z)).toBeGreaterThan(b.r + 0.5);
  });
});
