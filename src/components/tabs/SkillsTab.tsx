import { useEffect, useState } from 'react';
import { countItem, freeSlots, INVENTORY_SIZE } from '../../engine/inventory.ts';
import { getItem } from '../../engine/items.ts';
import { level, playerCombatLevel, totalLevel } from '../../engine/player.ts';
import {
  bestPickaxe, burnChance, FISHING_SPOTS, gatherChance, ORE_ROCKS, PICKAXE_IDS, pickaxeHint, RECIPES, skillTickMs, TREES, type GatherNode,
} from '../../engine/skilling.ts';
import { levelProgress, SKILL_NAMES, SKILLS, XP_TABLE, levelForXp, MAX_LEVEL, type SkillId } from '../../engine/xp.ts';
import type { GameApi } from '../../game/useGameState.ts';
import { api } from '../../lib/api.ts';
import { fmtNum } from '../../lib/format.ts';
import type { Session } from '../../lib/storage.ts';
import { ItemIcon } from '../Icons.tsx';
import { Bar, Panel } from '../ui.tsx';
import { ChatBox } from './CombatTab.tsx';

const SKILL_COLORS: Record<SkillId, string> = {
  magic: '#7c6cf0',
  attack: '#b83227', strength: '#3b8a3e', defence: '#2968b8', hitpoints: '#c84a6a', woodcutting: '#7a5a32', fishing: '#4a8ac8', cooking: '#c86a2a', mining: '#8a8a9a',
};

function Leaderboard({ session }: { session: Session }) {
  const [rows, setRows] = useState<{ rank: number; username: string; totalLevel: number; totalXp: number; combatLevel: number }[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (session.mode !== 'server') return;
    let alive = true;
    const load = () =>
      api
        .leaderboard(session.serverUrl)
        .then((r) => alive && (setRows(r.entries), setErr('')))
        .catch((e) => alive && setErr((e as Error).message));
    load();
    const iv = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [session]);
  if (session.mode !== 'server') {
    return <p className="text-sm text-parch-dim">Connect to a multiplayer server (Settings) to see the live leaderboard.</p>;
  }
  if (err) return <p className="text-sm text-crimson">{err}</p>;
  if (!rows) return <p className="text-sm text-parch-dim">Loading…</p>;
  return (
    <table className="w-full text-sm font-mono">
      <thead>
        <tr className="text-parch-dim text-xs">
          <th className="text-left">#</th>
          <th className="text-left">Name</th>
          <th className="text-right">Cmb</th>
          <th className="text-right">Total</th>
          <th className="text-right">XP</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.username} className={r.username.toLowerCase() === session.username.toLowerCase() ? 'text-gold' : ''}>
            <td>{r.rank}</td>
            <td className="truncate max-w-[110px]">{r.username}</td>
            <td className="text-right">{r.combatLevel}</td>
            <td className="text-right">{r.totalLevel}</td>
            <td className="text-right">{fmtNum(r.totalXp)}</td>
          </tr>
        ))}
        {rows.length === 0 && (
          <tr>
            <td colSpan={5} className="text-parch-dim">No adventurers yet.</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export default function SkillsTab({ game, session }: { game: GameApi; session: Session }) {
  const { player, activity } = game;
  const [open, setOpen] = useState<'woodcutting' | 'fishing' | 'mining' | 'cooking'>('woodcutting');
  const pick = bestPickaxe(player);
  const busy = activity.type === 'gather' || activity.type === 'cook';

  const nodeButton = (n: GatherNode) => {
    const lvl = level(player, n.skill);
    const locked = lvl < n.level;
    const noPick = n.skill === 'mining' && !pick;
    const active = activity.type === 'gather' && activity.nodeId === n.id;
    const perAttempt = (skillTickMs(player, n.id) / 1000).toFixed(2);
    return (
      <button
        key={n.id}
        className={`btn flex items-center gap-2 text-left px-2 py-1.5 ${active ? 'btn-active' : ''}`}
        disabled={locked || (noPick && !active)}
        onClick={() => (active ? game.stopActivity() : game.startGather(n.id))}
      >
        <ItemIcon id={n.product} size={30} />
        <span className="flex-1">
          <span className="block text-sm">{n.name}</span>
          <span className="block text-[10px] font-mono text-parch-dim">
            {locked
              ? `Requires Lv ${n.level}`
              : noPick
                ? 'Needs a pickaxe'
                : `${n.xp} xp · ${Math.round(gatherChance(lvl, n) * 100)}% · ${perAttempt}s`}
          </span>
        </span>
        <span className="text-xs">{active ? 'Stop' : locked || noPick ? '🔒' : 'Start'}</span>
      </button>
    );
  };

  const cookLvl = level(player, 'cooking');

  return (
    <div className="flex flex-col gap-2">
      <Panel title="Skills" right={<span className="text-xs font-mono text-parch-dim">Total {totalLevel(player)} · Combat {playerCombatLevel(player)}</span>}>
        <div className="grid grid-cols-2 gap-1.5">
          {SKILLS.map((s) => {
            const xp = player.xp[s];
            const lvl = levelForXp(xp);
            const next = lvl >= MAX_LEVEL ? xp : XP_TABLE[lvl + 1];
            return (
              <div key={s} className="slot aspect-auto! p-1.5" title={`${fmtNum(xp)} xp`}>
                <div className="flex items-center justify-between">
                  <span className="text-xs" style={{ color: SKILL_COLORS[s] === '#2968b8' ? '#6aa0e8' : SKILL_COLORS[s] }}>
                    {SKILL_NAMES[s]}
                  </span>
                  <span className="font-mono text-sm text-gold font-bold">{lvl}</span>
                </div>
                <Bar value={levelProgress(xp) * 100} max={100} color={SKILL_COLORS[s]} back="#1a1714" height={5} />
                <div className="text-[9px] font-mono text-parch-dim mt-0.5">
                  {fmtNum(xp)} / {fmtNum(next)} xp
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      <div className="grid grid-cols-4 gap-1.5">
        {(['woodcutting', 'fishing', 'mining', 'cooking'] as const).map((k) => (
          <button key={k} className={`btn text-xs px-1 ${open === k ? 'btn-active' : ''}`} onClick={() => setOpen(k)}>
            {SKILL_NAMES[k]}
          </button>
        ))}
      </div>

      {busy && (
        <Panel>
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <div className="text-sm mb-1">
                {activity.type === 'gather' ? (activity.nodeId.endsWith('_rock') ? 'Mining…' : 'Gathering…') : `Cooking ${getItem((activity as { rawId: string }).rawId).name}…`}
                <span className="text-parch-dim text-xs ml-2 font-mono">
                  Bag {INVENTORY_SIZE - freeSlots(player.inventory)}/{INVENTORY_SIZE}
                </span>
              </div>
              <Bar value={game.progress} max={1} color="#d4a843" back="#1a1714" height={8} />
            </div>
            <button className="btn btn-red" onClick={game.stopActivity}>
              Stop
            </button>
          </div>
        </Panel>
      )}

      {open === 'woodcutting' && (
        <Panel title={`Woodcutting · Lv ${level(player, 'woodcutting')}`}>
          <div className="flex flex-col gap-1.5">{TREES.map(nodeButton)}</div>
        </Panel>
      )}
      {open === 'fishing' && (
        <Panel title={`Fishing · Lv ${level(player, 'fishing')}`}>
          <div className="flex flex-col gap-1.5">{FISHING_SPOTS.map(nodeButton)}</div>
        </Panel>
      )}
      {open === 'mining' && (
        <Panel title={`Mining · Lv ${level(player, 'mining')}`}>
          <div className="flex items-center gap-2 mb-2 p-1.5 rounded bg-black/30 border border-edge">
            {pick ? <ItemIcon id={pick.id} size={30} /> : <span className="w-[30px] h-[30px] opacity-30 border border-dashed border-parch-dim rounded" />}
            <div className="flex-1 min-w-0">
              <div className="text-sm">{pick ? `Active: ${pick.name}` : 'No usable pickaxe'}</div>
              <div className="text-[10px] font-mono text-parch-dim">
                {pick
                  ? `${pick.speed}x speed (+${Math.round(((pick.speed ?? 1) - 1) * 100)}%) · auto-picked from bag/bank`
                  : pickaxeHint(player)}
              </div>
            </div>
          </div>
          <div className="flex gap-1 mb-2 flex-wrap">
            {PICKAXE_IDS.map((id) => {
              const d = getItem(id);
              const owned = player.inventory.some((s) => s?.id === id) || (player.bank[id] ?? 0) > 0;
              return (
                <span
                  key={id}
                  title={`${d.name} · Lv ${d.req?.level} · ${d.speed}x`}
                  className={`flex items-center gap-0.5 px-1 py-0.5 rounded text-[9px] font-mono border ${pick?.id === id ? 'border-gold text-gold' : owned ? 'border-edge text-parch' : 'border-edge/40 text-parch-dim opacity-60'}`}
                >
                  <ItemIcon id={id} size={16} /> {d.req?.level}
                </span>
              );
            })}
          </div>
          <div className="flex flex-col gap-1.5">{ORE_ROCKS.map(nodeButton)}</div>
        </Panel>
      )}
      {open === 'cooking' && (
        <Panel title={`Cooking · Lv ${cookLvl}`} right={<span className="text-[10px] text-parch-dim">Oakvale range</span>}>
          <div className="flex flex-col gap-1.5">
            {RECIPES.map((r) => {
              const have = countItem(player.inventory, r.raw);
              const locked = cookLvl < r.level;
              const active = activity.type === 'cook' && activity.rawId === r.raw;
              return (
                <button
                  key={r.raw}
                  className={`btn flex items-center gap-2 text-left px-2 py-1.5 ${active ? 'btn-active' : ''}`}
                  disabled={locked || (have === 0 && !active)}
                  onClick={() => (active ? game.stopActivity() : game.startCook(r.raw))}
                >
                  <ItemIcon id={r.raw} size={28} />
                  <span className="text-parch-dim">→</span>
                  <ItemIcon id={r.cooked} size={28} />
                  <span className="flex-1">
                    <span className="block text-sm">
                      {getItem(r.cooked).name} <span className="text-heal text-xs">+{getItem(r.cooked).heal} HP</span>
                    </span>
                    <span className="block text-[10px] font-mono text-parch-dim">
                      {locked ? `Requires Lv ${r.level}` : `${r.xp} xp · burn ${Math.round(burnChance(cookLvl, r) * 100)}% · have ${have}`}
                    </span>
                  </span>
                  <span className="text-xs">{active ? 'Stop' : 'Cook all'}</span>
                </button>
              );
            })}
          </div>
        </Panel>
      )}

      <ChatBox messages={game.messages} />

      <Panel title="Leaderboard">
        <Leaderboard session={session} />
      </Panel>
    </div>
  );
}
