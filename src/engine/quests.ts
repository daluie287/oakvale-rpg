import { grantXp, MAX_GP, type Player } from './player.ts';
import { storeItem, type ActionResult } from './economy.ts';
import type { SkillId } from './xp.ts';
import { NPCS, QUESTS, type QuestDef, type QuestEvent, type QuestId, type QuestStatus } from './questData.ts';

export * from './questData.ts';

export function totalQuestPoints(p: Player): number {
  return QUESTS.reduce((n, q) => n + (p.quests[q.id]?.completed ? q.qp : 0), 0);
}

export function getQuestStatus(p: Player, id: QuestId): QuestStatus {
  const progress = p.quests[id];
  if (!progress) return 'available';
  if (progress.completed) return 'completed';
  const quest = QUESTS.find(q => q.id === id);
  return quest?.objectives.every((o, i) => progress.counts[i] >= o.target) ? 'ready' : 'active';
}

export function isQuestReadyToTurnIn(p: Player, id: QuestId) {
  return getQuestStatus(p, id) === 'ready';
}

export function acceptQuest(p: Player, id: QuestId): ActionResult {
  const q = QUESTS.find(q => q.id === id);
  if (!q || p.quests[id]) return { player: p, ok: false, message: 'Quest unavailable.' };
  const progress = { counts: q.objectives.map(() => 0), completed: false };
  return { player: { ...p, quests: { ...p.quests, [id]: progress } }, ok: true, message: 'Started ' + q.name };
}

export function recordQuestEvent(p: Player, event: QuestEvent): Player {
  let quests = p.quests;
  for (const q of QUESTS) {
    const progress = quests[q.id];
    if (!progress || progress.completed) continue;
    const counts = q.objectives.map((o, i) => Math.min(o.target, progress.counts[i] + Number(o.matches(event))));
    if (counts.some((n, i) => n !== progress.counts[i])) quests = { ...quests, [q.id]: { ...progress, counts } };
  }
  return quests === p.quests ? p : { ...p, quests };
}

export function turnInQuest(p: Player, id: QuestId): ActionResult {
  const q: QuestDef | undefined = QUESTS.find(q => q.id === id);
  if (!q || !isQuestReadyToTurnIn(p, id)) return { player: p, ok: false, message: 'Quest not ready.' };
  let player = q.item ? storeItem(p, q.item) : p;
  if (!player || p.gp + q.gp > MAX_GP) return { player: p, ok: false, message: 'Make room for your rewards.' };
  for (const [skill, amount] of Object.entries(q.xp)) player = grantXp(player, skill as SkillId, amount).player;
  const quests = { ...p.quests, [id]: { ...p.quests[id], completed: true } };
  return { player: { ...player, quests, gp: p.gp + q.gp }, ok: true, message: 'Completed ' + q.name };
}

/** Floating NPC marker: `available` = gold `!`, `ready` = bright gold `?`, `active` = silver `?`. */
export type NpcMarker = 'available' | 'ready' | 'active' | null;

export function questsForNpc(npc: keyof typeof NPCS): readonly QuestDef[] {
  return QUESTS.filter(q => q.npc === npc);
}

export function npcQuestMarker(p: Player, npc: keyof typeof NPCS): NpcMarker {
  const statuses = questsForNpc(npc).map(q => getQuestStatus(p, q.id as QuestId));
  if (statuses.includes('ready')) return 'ready';
  if (statuses.includes('available')) return 'available';
  if (statuses.includes('active')) return 'active';
  return null;
}

/** Objective progress as [done, total] summed over all objectives. */
export function questProgress(p: Player, id: QuestId): { done: number; total: number } {
  const q = QUESTS.find(x => x.id === id);
  if (!q) return { done: 0, total: 1 };
  const counts = p.quests[id]?.counts ?? [];
  const total = q.objectives.reduce((n, o) => n + o.target, 0);
  const done = p.quests[id]?.completed ? total : q.objectives.reduce((n, o, i) => n + Math.min(o.target, counts[i] ?? 0), 0);
  return { done, total };
}

export const MAX_QUEST_POINTS = QUESTS.reduce((n, q) => n + q.qp, 0);
