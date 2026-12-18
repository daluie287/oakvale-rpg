import { useEffect, useRef, useState } from 'react';
import { countItem, freeSlots, INVENTORY_SIZE } from '../../engine/inventory.ts';
import { getItem, TIER_INFO, TIERS, type TierId } from '../../engine/items.ts';
import { canForge, canSmelt, FORGE_RECIPES, metalName, SMELT_RECIPES, type ForgeRecipe, type SmeltRecipe } from '../../engine/smithing.ts';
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
  magic: '#7c6cf0', smithing: '#a8743a', ranged: '#5f8a3a',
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

type SkillPanel = 'woodcutting' | 'fishing' | 'mining' | 'cooking' | 'smithing';
const PANELS: SkillPanel[] = ['woodcutting', 'fishing', 'mining', 'cooking', 'smithing'];

/** Open the Skills tab at a panel (e.g. the furnace / anvil open Smithing ▸ Smelt / Forge). */
export interface SkillsView {
  panel: 'smithing';
  section: 'smelt' | 'forge';
  nonce: number;
}

const PIECE_LABEL: Record<ForgeRecipe['piece'], string> = { weapon: 'Weapon', helm: 'Helm', shield: 'Shield', body: 'Body', legs: 'Legs', pickaxe: 'Pickaxe' };

/** "+12 Att · +9 Str · +4 Def" or "1.6x mining speed". */
function statPreview(id: string): string {
  const d = getItem(id);
  if (d.speed) return `${d.speed}x mining speed`;
  const b = d.bonuses;
  if (!b) return '';
  return [b.att ? `+${b.att} Att` : '', b.str ? `+${b.str} Str` : '', b.def ? `+${b.def} Def` : ''].filter(Boolean).join(' \u00b7 ');
}

/**
 * Smithing: Smelt Ores → Bars (furnace) and Forge Bars → Gear & Pickaxes (anvil, tier filter).
 * Each row shows inputs with owned counts, Lv requirement and XP; actions repeat until out of materials.
 */
export function SmithingPanel({ game, initialSection = 'smelt' }: { game: GameApi; initialSection?: 'smelt' | 'forge' }) {
  const { player, activity } = game;
  const [section, setSection] = useState<'smelt' | 'forge'>(initialSection);
  const lvl = level(player, 'smithing');
  // Default the forge filter to the best tier the player can currently work.
  const [tier, setTier] = useState<TierId>(() => [...TIERS].reverse().find((t) => lvl >= TIER_INFO[t].level) ?? 'bronze');
  const active = (mode: 'smelt' | 'forge', id: string) => activity.type === 'smith' && activity.mode === mode && activity.recipeId === id;
  const inputs = (list: { id: string; qty: number }[]) =>
    list.map((it) => {
      const have = countItem(player.inventory, it.id);
      return (
        <span key={it.id} className={`inline-flex items-center gap-0.5 mr-1.5 ${have >= it.qty ? 'text-parch' : 'text-crimson'}`}>
          <ItemIcon id={it.id} size={14} />
          {it.qty}× {getItem(it.id).name.replace(' Ore', '')} <span className="text-parch-dim">({have})</span>
        </span>
      );
    });

  const smeltRow = (r: SmeltRecipe) => {
    const check = canSmelt(player, r.id);
    const on = active('smelt', r.id);
    const locked = lvl < r.level;
    return (
      <div key={r.id} className={`flex items-center gap-2 p-1.5 rounded border ${on ? 'border-gold bg-gold/10' : 'border-edge/60 bg-black/20'}`} data-testid={`smelt-${r.id}`}>
        <ItemIcon id={r.id} size={30} />
        <div className="flex-1 min-w-0">
          <div className="text-sm truncate">{getItem(r.id).name}</div>
          <div className="text-[10px] font-mono leading-snug">{inputs(r.inputs)}</div>
          <div className="text-[10px] font-mono text-parch-dim">
            <span className={locked ? 'text-crimson' : ''}>Lv {r.level}</span> · {r.xp} xp
          </div>
        </div>
        <button
          className={`btn min-h-[44px] min-w-[64px] text-xs ${on ? 'btn-red' : 'btn-gold'}`}
          disabled={!on && !check.ok}
          title={check.ok ? undefined : check.reason}
          onClick={() => (on ? game.stopActivity() : game.smelt(r.id))}
        >
          {on ? 'Stop' : 'Smelt'}
        </button>
      </div>
    );
  };

  const forgeRow = (r: ForgeRecipe) => {
    const check = canForge(player, r.id);
    const on = active('forge', r.id);
    const locked = lvl < r.level;
    return (
      <div key={r.id} className={`flex items-center gap-2 p-1.5 rounded border ${on ? 'border-gold bg-gold/10' : 'border-edge/60 bg-black/20'}`} data-testid={`forge-${r.id}`}>
        <ItemIcon id={r.id} size={30} />
        <div className="flex-1 min-w-0">
          <div className="text-sm truncate">
            {getItem(r.id).name} <span className="text-[10px] text-parch-dim">{PIECE_LABEL[r.piece]}</span>
          </div>
          <div className="text-[10px] font-mono leading-snug">{inputs([{ id: r.bar, qty: r.bars }])}</div>
          <div className="text-[10px] font-mono text-parch-dim truncate">
            <span className={locked ? 'text-crimson' : ''}>Lv {r.level}</span> · {r.xp} xp · <span className="text-heal">{statPreview(r.id)}</span>
          </div>
        </div>
        <button
          className={`btn min-h-[44px] min-w-[64px] text-xs ${on ? 'btn-red' : 'btn-gold'}`}
          disabled={!on && !check.ok}
          title={check.ok ? undefined : check.reason}
          onClick={() => (on ? game.stopActivity() : game.forge(r.id))}
        >
          {on ? 'Stop' : 'Forge'}
        </button>
      </div>
    );
  };

  return (
    <Panel title={`Smithing · Lv ${lvl}`} right={<span className="text-[10px] text-parch-dim">Borin&apos;s furnace &amp; anvil</span>}>
      <div className="grid grid-cols-2 gap-1.5 mb-2" role="tablist">
        <button className={`btn min-h-[44px] text-xs ${section === 'smelt' ? 'btn-active' : ''}`} aria-pressed={section === 'smelt'} onClick={() => setSection('smelt')}>
          🔥 Smelt Ores → Bars
        </button>
        <button className={`btn min-h-[44px] text-xs ${section === 'forge' ? 'btn-active' : ''}`} aria-pressed={section === 'forge'} onClick={() => setSection('forge')}>
          ⚒️ Forge Gear
        </button>
      </div>
      {section === 'smelt' ? (
        <div className="flex flex-col gap-1.5" data-testid="smelt-section">
          {SMELT_RECIPES.map(smeltRow)}
        </div>
      ) : (
        <div data-testid="forge-section">
          <div className="grid grid-cols-6 gap-1 mb-2">
            {TIERS.map((t) => (
              <button
                key={t}
                className={`btn min-h-[44px] px-0 text-[10px] ${tier === t ? 'btn-active' : ''}`}
                aria-pressed={tier === t}
                onClick={() => setTier(t)}
              >
                {metalName(t)}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">{FORGE_RECIPES.filter((r) => r.tier === tier).map(forgeRow)}</div>
        </div>
      )}
    </Panel>
  );
}

export default function SkillsTab({ game, session, initialView }: { game: GameApi; session: Session; initialView?: SkillsView }) {
  const { player, activity } = game;
  const [open, setOpen] = useState<SkillPanel>(initialView?.panel ?? 'woodcutting');
  const smithRef = useRef<HTMLDivElement>(null);
  // Opened from the furnace / anvil: bring the Smithing panel into view.
  useEffect(() => {
    if (initialView) smithRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [initialView]);
  const pick = bestPickaxe(player);
  const busy = activity.type === 'gather' || activity.type === 'cook' || activity.type === 'smith';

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

      <div className="grid grid-cols-5 gap-1" ref={smithRef}>
        {PANELS.map((k) => (
          <button key={k} className={`btn min-h-[44px] text-[10px] px-0.5 ${open === k ? 'btn-active' : ''}`} aria-pressed={open === k} onClick={() => setOpen(k)}>
            {SKILL_NAMES[k]}
          </button>
        ))}
      </div>

      {busy && (
        <Panel>
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <div className="text-sm mb-1">
                {activity.type === 'gather'
                  ? (activity.nodeId.endsWith('_rock') ? 'Mining…' : 'Gathering…')
                  : activity.type === 'smith'
                    ? `${activity.mode === 'smelt' ? 'Smelting' : 'Forging'} ${getItem(activity.recipeId).name}…`
                    : activity.type === 'cook' ? `Cooking ${getItem(activity.rawId).name}…` : null}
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

      {open === 'smithing' && <SmithingPanel game={game} initialSection={initialView?.section} />}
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
