import type { Player } from '../engine/player.ts';
import { getQuestStatus, MAX_QUEST_POINTS, NPCS, QUESTS, questProgress, totalQuestPoints, type QuestId } from '../engine/quests.ts';
import { ZONE_MAP } from '../engine/monsters.ts';
import { rewardText } from './NpcDialogueSheet.tsx';
import { Bar, Modal } from './ui.tsx';

const STATUS = {
  available: { label: 'Not started', cls: 'text-parch-dim' },
  active: { label: 'In progress', cls: 'text-[#c8ccd4]' },
  ready: { label: 'Ready to turn in', cls: 'text-gold' },
  completed: { label: 'Completed', cls: 'text-heal' },
} as const;

/** The first active (or ready) quest, for the compact tracker. */
export function trackedQuest(p: Player) {
  return QUESTS.find((q) => getQuestStatus(p, q.id) === 'ready') ?? QUESTS.find((q) => getQuestStatus(p, q.id) === 'active') ?? null;
}

/** Compact tappable Active Quest Tracker bar (World tab). */
export function QuestTracker({ player, onOpen }: { player: Player; onOpen: () => void }) {
  const q = trackedQuest(player);
  const qp = totalQuestPoints(player);
  if (!q) {
    return (
      <button className="btn w-full text-xs flex items-center justify-between" onClick={onOpen} data-testid="quest-tracker">
        <span>📜 Quests</span>
        <span className="font-mono text-gold">
          {qp}/{MAX_QUEST_POINTS} QP
        </span>
      </button>
    );
  }
  const prog = questProgress(player, q.id);
  const ready = getQuestStatus(player, q.id) === 'ready';
  return (
    <button className="btn w-full text-left flex items-center gap-2 py-1" onClick={onOpen} data-testid="quest-tracker" aria-label={`Active quest: ${q.name}`}>
      <span className="text-base" aria-hidden>
        📜
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex justify-between text-[11px]">
          <span className="truncate font-bold">{q.name}</span>
          <span className={`font-mono ${ready ? 'text-gold' : 'text-parch-dim'}`}>{ready ? `Return to ${NPCS[q.npc].name}` : `${prog.done}/${prog.total}`}</span>
        </span>
        <Bar value={prog.done} max={prog.total} color="#d4a843" back="#1a1714" height={6} />
      </span>
    </button>
  );
}

/** Quests journal: all quests, Quest Points, objectives, NPC locations and rewards. */
export default function QuestsModal({ player, onClose }: { player: Player; onClose: () => void }) {
  const qp = totalQuestPoints(player);
  return (
    <Modal title="Quest Journal" onClose={onClose}>
      <div className="flex items-center justify-between mb-2 text-sm">
        <span className="text-parch-dim">Quest Points</span>
        <span className="font-mono text-gold font-bold" data-testid="quest-points">
          {qp} / {MAX_QUEST_POINTS} QP
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {QUESTS.map((q) => {
          const id = q.id as QuestId;
          const status = getQuestStatus(player, id);
          const counts = player.quests[id]?.counts ?? [];
          const npc = NPCS[q.npc];
          return (
            <div key={id} className="rounded border border-edge bg-black/25 p-2" data-testid={`journal-${id}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-sm">{q.name}</span>
                <span className={`text-[10px] font-mono ${STATUS[status].cls}`}>{STATUS[status].label}</span>
              </div>
              <div className="text-[11px] text-parch-dim">
                {npc.name} · {npc.zones.map((z) => ZONE_MAP[z].name).join(' / ')}
              </div>
              <ul className="text-[11px] mt-0.5">
                {q.objectives.map((o, j) => (
                  <li key={o.label} className={status === 'completed' || (counts[j] ?? 0) >= o.target ? 'text-heal' : 'text-parch'}>
                    {o.label}{' '}
                    <span className="font-mono">
                      {status === 'completed' ? o.target : Math.min(o.target, counts[j] ?? 0)}/{o.target}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="text-[10px] text-[#9fe0a0] mt-0.5">Rewards: {rewardText(q)}</div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
