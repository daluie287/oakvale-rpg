import { getItem } from '../engine/items.ts';
import type { Player } from '../engine/player.ts';
import { getQuestStatus, npcQuestMarker, NPCS, questProgress, questsForNpc, type QuestDef, type QuestId } from '../engine/quests.ts';
import { SKILL_NAMES, type SkillId } from '../engine/xp.ts';
import { fmtNum } from '../lib/format.ts';
import type { NpcId } from '../world/navigation.ts';
import { BottomSheet } from './ItemActionSheet.tsx';
import { NpcMarkerBadge } from './npcUi.tsx';
import { Bar } from './ui.tsx';

/** "250 gp · 400 Cooking XP · Demon Slayer Trophy" */
export function rewardText(q: QuestDef): string {
  const parts: string[] = [];
  if (q.gp) parts.push(`${fmtNum(q.gp)} gp`);
  for (const [skill, xp] of Object.entries(q.xp)) parts.push(`${fmtNum(xp ?? 0)} ${SKILL_NAMES[skill as SkillId]} XP`);
  if (q.item) parts.push(getItem(q.item).name);
  parts.push(`${q.qp} QP`);
  return parts.join(' · ');
}

const STATUS_LABEL = { available: 'New quest', active: 'In progress', ready: 'Ready to turn in!', completed: 'Completed' } as const;

/**
 * NPC dialogue & quest sheet. Same mobile-safe fixed-above-the-tab-bar bottom sheet as the item
 * sheet (44px targets, closes via X / Escape / outside tap, focus moved without scrolling iOS).
 */
export default function NpcDialogueSheet({ npcId, player, onClose, onAccept, onTurnIn, onOpenShop, onOpenBank }: {
  npcId: NpcId;
  player: Player;
  onClose: () => void;
  onAccept: (id: QuestId) => void;
  onTurnIn: (id: QuestId) => void;
  onOpenShop?: () => void;
  onOpenBank?: () => void;
}) {
  const npc = NPCS[npcId];
  const quests = questsForNpc(npcId);
  const statuses = quests.map((q) => getQuestStatus(player, q.id as QuestId));
  // Pick a line that fits the moment: thanks when something is ready, the pitch otherwise.
  const line = statuses.includes('ready')
    ? 'You did it! Hand it over and I will see you rewarded.'
    : statuses.every((s) => s === 'completed') && quests.length
      ? `${npc.lines[0]} And thank you again for your help.`
      : npc.lines[statuses.includes('active') ? 1 : 0];

  return (
    <BottomSheet
      label={`${npc.name} dialogue`}
      testId="npc-sheet"
      onClose={onClose}
      header={
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1">
            <span className="text-gold font-bold text-sm">{npc.name}</span>
            <NpcMarkerBadge marker={npcQuestMarker(player, npcId)} size="sm" />
          </div>
          <div className="text-[11px] text-parch-dim leading-tight">{npc.title}</div>
        </div>
      }
    >
      <p className="text-[13px] leading-snug text-parch mb-2 italic" data-testid="npc-line">
        “{line}”
      </p>
      {quests.length > 0 && (
        <div className="flex flex-col gap-1.5 mb-2">
          {quests.map((q, i) => {
            const id = q.id as QuestId;
            const status = statuses[i];
            const prog = questProgress(player, id);
            const counts = player.quests[id]?.counts ?? [];
            return (
              <div key={id} className="rounded border border-edge/70 bg-black/25 p-2" data-testid={`npc-quest-${id}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-parch">{q.name}</span>
                  <span className={`text-[10px] font-mono ${status === 'ready' ? 'text-gold' : status === 'completed' ? 'text-heal' : 'text-parch-dim'}`}>
                    {STATUS_LABEL[status]}
                  </span>
                </div>
                <ul className="text-[11px] text-parch-dim mt-0.5">
                  {q.objectives.map((o, j) => (
                    <li key={o.label}>
                      {o.label}
                      {status !== 'available' && (
                        <span className="font-mono"> {Math.min(o.target, status === 'completed' ? o.target : counts[j] ?? 0)}/{o.target}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {(status === 'active' || status === 'ready') && (
                  <div className="mt-1">
                    <Bar value={prog.done} max={prog.total} color="#d4a843" back="#1a1714" height={8} />
                  </div>
                )}
                <div className="text-[10px] text-[#9fe0a0] mt-1">Rewards: {rewardText(q)}</div>
                {status === 'available' && (
                  <button className="btn btn-gold w-full mt-1.5 text-sm" onClick={() => onAccept(id)}>
                    Accept Quest
                  </button>
                )}
                {status === 'ready' && (
                  <button className="btn btn-gold w-full mt-1.5 text-sm" onClick={() => onTurnIn(id)}>
                    Turn In Quest
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {(onOpenShop || onOpenBank) && (
        <div className="grid grid-cols-1 gap-1.5">
          {onOpenShop && (
            <button className="btn text-sm" onClick={onOpenShop}>
              Open Shop
            </button>
          )}
          {onOpenBank && (
            <button className="btn text-sm" onClick={onOpenBank}>
              Open Bank
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
