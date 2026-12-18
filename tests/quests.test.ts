import { describe, expect, it } from 'vitest';
import {
  QUESTS, acceptQuest, addItem, applyLevel40Boost, castSpell, combatTick, cook, countItem,
  gather, getMonster, getQuestStatus, isQuestReadyToTurnIn, newPlayer, recordQuestEvent,
  sanitizePlayer, sequenceRng, startEncounter, totalQuestPoints, turnInQuest, type Player,
} from '../src/engine/index.ts';

function adventurer() {
  let p = applyLevel40Boost(newPlayer('Hero')).player;
  for (const q of QUESTS) {
    expect(getQuestStatus(p, q.id)).toBe('available');
    p = acceptQuest(p, q.id).player;
    expect(acceptQuest(p, q.id).ok).toBe(false);
    expect(turnInQuest(p, q.id).player).toBe(p);
  }
  return p;
}

it('tracks successful cooking and mining, distinct combat casts, visits and both kill styles', () => {
  let p = adventurer();
  p.inventory = addItem(addItem(p.inventory, 'raw_shrimp', 2).inv, 'bronze_pickaxe', 1).inv;
  for (let i = 0; i < 2; i++) p = cook(p, 'raw_shrimp', () => 0.9).player;
  for (let i = 0; i < 3; i++) p = gather(p, 'copper_rock', () => 0).player;
  // Hit for maximum damage, then skip optional drops.
  const hit = () => sequenceRng([0, ...Array(20).fill(0.99)]);
  for (const id of ['fireball', 'fireball', 'frost_blast'] as const) {
    p = castSpell(p, { ...getMonster('skeleton'), hp: 1 }, id, hit()).player;
  }
  expect(getQuestStatus(p, 'trial_elements')).toBe('active');
  expect(getQuestStatus(p, 'echoes_crypt')).toBe('active');
  p = recordQuestEvent(p, { kind: 'visit', zone: 'crypt' });
  const demon = { ...getMonster('lesser_demon'), hp: 1 };
  p = castSpell(p, demon, 'lightning_bolt', hit()).player;
  p = combatTick(p, { ...startEncounter(demon.id), monsterHp: 1 }, hit()).player;
  p = sanitizePlayer(JSON.parse(JSON.stringify(p)))!;
  const before = p;
  expect(totalQuestPoints(p)).toBe(0);
  for (const q of QUESTS) {
    expect(isQuestReadyToTurnIn(p, q.id), q.name).toBe(true);
    p = turnInQuest(p, q.id).player;
    expect(getQuestStatus(p, q.id)).toBe('completed');
    expect(turnInQuest(p, q.id).player).toBe(p);
    expect(acceptQuest(p, q.id).player).toBe(p);
  }
  expect(totalQuestPoints(sanitizePlayer(p)!)).toBe(9);
  expect(p.gp - before.gp).toBe(4700);
  expect(countItem(p.inventory, 'demon_slayer_trophy')).toBe(1);
  const gains = { cooking: 400, mining: 500, attack: 3700, strength: 2500, defence: 1200, magic: 4700 };
  for (const [s, xp] of Object.entries(gains)) {
    const skill = s as keyof Player['xp'];
    expect(p.xp[skill] - before.xp[skill]).toBe(xp);
  }
});

it('ignores unrelated events and banks the trophy with a full bag', () => {
  const p = adventurer();
  const kill = { kind: 'kill', monsterId: 'lesser_demon', zone: 'peak' } as const;
  expect(recordQuestEvent(p, { ...kill, zone: 'crypt' })).toBe(p);
  p.inventory.fill({ id: 'bread', qty: 1 });
  const ready = recordQuestEvent(recordQuestEvent(p, kill), kill);
  expect(turnInQuest(ready, 'bane_demon').player.bank.demon_slayer_trophy).toBe(1);
});

it('repairs malformed quest counters and discards unknown quests', () => {
  const p = sanitizePlayer({ ...newPlayer('Hero'), quests: {
    fake: {}, bane_demon: {}, trial_elements: { counts: [-2, 99, '1'], completed: 'yes' },
  } })!;
  expect(p.quests).toEqual({ trial_elements: { counts: [0, 1, 0], completed: false } });
});

describe('NPC quest markers & progress (v3 Phase 2B)', () => {
  it('gold ! when available, bright ? when ready, silver ? while in progress, none when done', async () => {
    const { npcQuestMarker, questProgress, questsForNpc, MAX_QUEST_POINTS, acceptQuest, recordQuestEvent, turnInQuest } = await import('../src/engine/quests.ts');
    const { newPlayer } = await import('../src/engine/player.ts');
    expect(MAX_QUEST_POINTS).toBe(9);
    expect(questsForNpc('kael').map((q) => q.id)).toEqual(['echoes_crypt', 'bane_demon']);
    expect(questsForNpc('maren')).toEqual([]);
    let p = newPlayer('Q', 0);
    expect(npcQuestMarker(p, 'rowan')).toBe('available');
    expect(npcQuestMarker(p, 'maren')).toBeNull();
    p = acceptQuest(p, 'oakvale_stew').player;
    expect(npcQuestMarker(p, 'rowan')).toBe('active');
    expect(questProgress(p, 'oakvale_stew')).toEqual({ done: 0, total: 2 });
    p = recordQuestEvent(recordQuestEvent(p, { kind: 'cook' }), { kind: 'cook' });
    expect(npcQuestMarker(p, 'rowan')).toBe('ready');
    expect(questProgress(p, 'oakvale_stew')).toEqual({ done: 2, total: 2 });
    p = turnInQuest(p, 'oakvale_stew').player;
    expect(npcQuestMarker(p, 'rowan')).toBeNull();
    // Kael: one quest in progress + one available → the available ! wins
    p = acceptQuest(p, 'echoes_crypt').player;
    expect(npcQuestMarker(p, 'kael')).toBe('available');
    p = acceptQuest(p, 'bane_demon').player;
    expect(npcQuestMarker(p, 'kael')).toBe('active');
    expect(questProgress(p, 'trial_elements')).toEqual({ done: 0, total: 3 });
  });
});
