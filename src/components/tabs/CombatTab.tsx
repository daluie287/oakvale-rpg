import { useMemo, useState } from 'react';
import { npcQuestMarker, type NpcMarker } from '../../engine/quests.ts';
import { ZONE_NPCS, type NpcId, type StationKind } from '../../world/navigation.ts';
import NpcDialogueSheet from '../NpcDialogueSheet.tsx';
import QuestsModal, { QuestTracker, SlayerTracker } from '../QuestsModal.tsx';
import SpellBar, { ManaBar } from '../SpellBar.tsx';
import { combatTriangleModifier, maxHit, playerAttackStyle, playerMelee, rangedMaxHit, STYLE_INFO, type CombatRelation } from '../../engine/combat.ts';
import { getItem } from '../../engine/items.ts';
import { getMonster, monsterWeakness, ZONE_MAP, type AttackStyle } from '../../engine/monsters.ts';
import { maxHp, type CombatStyle } from '../../engine/player.ts';
import { bestPickaxe, GATHER_NODES } from '../../engine/skilling.ts';
import { SKILL_NAMES } from '../../engine/xp.ts';
import { gatherAction, gearTints, SPELL_COOLDOWN_MS, type GameApi } from '../../game/useGameState.ts';
import { ItemIcon, MonsterGlyph, UiIcon } from '../Icons.tsx';
import { Bar, Panel, Toggle } from '../ui.tsx';
import FastTravelSheet from '../FastTravelSheet.tsx';
import { SHEET_ANCHOR } from '../ItemActionSheet.tsx';
import Viewport from '../Viewport.tsx';
import type { ViewEntity, ViewLoot } from '../viewportTypes.ts';

const STYLE_NAME: Record<AttackStyle, string> = { melee: 'Melee', ranged: 'Ranged', magic: 'Magic' };
const RELATION_UI: Record<CombatRelation, { label: string; short: string; cls: string; glyph: string }> = {
  advantage: { label: 'Advantage', short: 'Adv', cls: 'text-heal', glyph: '\u25B2' },
  neutral: { label: 'Neutral', short: 'Even', cls: 'text-parch-dim', glyph: '\u25C6' },
  disadvantage: { label: 'Disadvantage', short: 'Weak', cls: 'text-crimson', glyph: '\u25BC' },
};

/** "Melee · Weak: Magic" + ▲/◆/▼ for the hero's current weapon style vs this monster (combat triangle). */
export function StyleBadge({ monsterId, attack }: { monsterId: string; attack: AttackStyle }) {
  const m = getMonster(monsterId);
  const rel = RELATION_UI[combatTriangleModifier(attack, m.combatStyle).relation];
  return (
    <span className="flex items-center gap-1 text-[9px] font-mono leading-tight" data-testid="style-badge" title={`Your ${STYLE_NAME[attack]}: ${rel.label}`}>
      <span className="truncate text-parch-dim">
        {STYLE_NAME[m.combatStyle]} · Weak: {STYLE_NAME[monsterWeakness(m.combatStyle)]}
      </span>
      <span className={`shrink-0 ${rel.cls}`} aria-label={rel.label}>
        {rel.glyph}
      </span>
    </span>
  );
}

export function ChatBox({ messages }: { messages: { id: number; text: string; color?: string }[] }) {
  return (
    <div className="panel p-2 h-28 overflow-y-auto scroll-thin flex flex-col-reverse font-mono text-[12px] leading-snug">
      <div>
        {messages.slice(-25).map((m) => (
          <div key={m.id} style={{ color: m.color ?? '#e8dcc8' }}>
            {m.text}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function CombatTab({ game, use3D, onWebGLFail, onNavigate, onStation }: {
  game: GameApi; use3D: boolean; onWebGLFail: () => void; onNavigate?: (tab: 'gear' | 'bag') => void;
  /** Borin's furnace / anvil was used: open Skills ▸ Smithing. */
  onStation?: (kind: StationKind) => void;
}) {
  const { player, spawns, targetKey, zone } = game;
  const [showQuests, setShowQuests] = useState(false);
  const npcMarkers = useMemo(() => {
    const out: Partial<Record<NpcId, NpcMarker>> = {};
    // v5: the 3D overworld shows every region's NPCs, so mark them all (2D only renders this region's).
    for (const n of Object.values(ZONE_NPCS).flat()) out[n.npcId] = npcQuestMarker(player, n.npcId);
    return out;
  }, [player.quests]); // eslint-disable-line react-hooks/exhaustive-deps
  const goTo = (tab: 'gear' | 'bag') => {
    game.closeNpc();
    onNavigate?.(tab);
  };
  const pick = bestPickaxe(player);
  const gear = useMemo(() => gearTints(player), [player.equipment, pick?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const entities = useMemo<ViewEntity[]>(
    () =>
      spawns.map((s) => {
        const m = getMonster(s.monsterId);
        return { key: s.key, kind: 'monster', monsterId: s.monsterId, name: m.name, hp: s.hp, maxHp: m.hp, level: m.level, dead: s.dead };
      }),
    [spawns],
  );
  const groundLoot = useMemo<ViewLoot[]>(
    () =>
      // v5: every region's piles (overworld coordinates); the 2D view filters to the current region.
      game.groundLoot
        .map((g) => ({
          key: g.key, x: g.pos.x, z: g.pos.z, rare: g.rare, zone: g.zone,
          label: g.items.map((i) => `${i.qty > 1 ? `${i.qty} \u00d7 ` : ''}${getItem(i.id).name}`).join(', '),
        })),
    [game.groundLoot, zone],
  );
  const attackStyle = playerAttackStyle(player);
  const mhp = maxHp(player);
  const fighting = game.activity.type === 'combat';
  const gathering = game.activity.type === 'gather' ? game.activity : null;
  const gatherNode = gathering ? GATHER_NODES[gathering.nodeId] : null;
  const sceneActivity = useMemo(
    () => (gathering?.spot ? { spot: gathering.spot, action: gatherAction(gathering.nodeId) } : null),
    [gathering?.spot, gathering?.nodeId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const walkTarget = (key: string) => game.target(key, { walk: use3D });
  const target = spawns.find((s) => s.key === targetKey);
  const foods = player.inventory
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s && getItem(s.id).kind === 'food')
    .reduce<{ id: string; slot: number; count: number }[]>((acc, { s, i }) => {
      const e = acc.find((a) => a.id === s!.id);
      if (e) e.count++;
      else acc.push({ id: s!.id, slot: i, count: 1 });
      return acc;
    }, []);
  const [travelOpen, setTravelOpen] = useState(false);
  const region = ZONE_MAP[zone];

  return (
    <div className="flex flex-col gap-2">
      <div {...SHEET_ANCHOR} className="flex items-center justify-between gap-1 panel pl-2">
        <span className="text-sm text-gold">{region.name} · Lv {region.recommended}+</span>
        <button className="btn flex items-center gap-1 text-xs shrink-0" aria-haspopup="dialog" aria-expanded={travelOpen}
          onClick={() => setTravelOpen(!travelOpen)}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="10" />
            <path d="M17 5l-2 9-8 5 2-9Z" fill="#7ad8ff" /><path d="M9 10l6 4-8 5Z" fill="#2968b8" />
          </svg>
          Teleport / Map
        </button>
      </div>
      <QuestTracker player={player} onOpen={() => setShowQuests(true)} />
      <SlayerTracker player={player} onOpen={() => setShowQuests(true)} />

      {/* World viewport */}
      <div className="world-viewport panel overflow-hidden p-0 h-[46vh] min-h-[280px] max-h-[520px] relative">
        {game.regionBanner && (
          <div key={game.regionBanner.id} className="region-banner" role="status" data-testid="region-banner">
            {game.regionBanner.text}
          </div>
        )}
        <Viewport
          use3D={use3D}
          onWebGLFail={onWebGLFail}
          zone={zone}
          spawnGateId={game.spawnGateId}
          onGate={game.travelThroughGate}
          onNpc={game.openNpc}
          npcMarkers={npcMarkers}
          entities={entities}
          player={{ name: player.name, hp: player.hp, maxHp: mhp, gear }}
          targetKey={targetKey}
          onTarget={walkTarget}
          onResource={game.tapResource}
          onGround={game.walkTo}
          onArrive={game.arrive}
          onSceneActive={game.setSceneActive}
          activity={sceneActivity}
          groundLoot={groundLoot}
          onLoot={game.pickupGroundLoot}
          onStation={onStation}
          onRegionChange={game.regionChange}
          teleport={game.teleport}
          worldPos={game.getWorldPos}
          onRememberPos={game.rememberWorldPos}
          fx={game.fx}
          walkToTarget
          progress={fighting || gathering ? game.progress : undefined}
        />
      </div>

      {/* Quick targets */}
      <div className="grid grid-cols-3 gap-1.5">
        {spawns.map((s) => {
          const m = getMonster(s.monsterId);
          const selected = s.key === targetKey;
          return (
            <button
              key={s.key}
              className={`btn flex items-center gap-1 px-1.5 py-1 text-left ${selected ? 'btn-active' : ''}`}
              disabled={s.dead}
              onClick={() => walkTarget(s.key)}
            >
              <MonsterGlyph shape={m.shape} color={m.color} size={30} />
              <span className="flex-1 min-w-0">
                <span className="block text-[11px] leading-tight truncate">{m.name}</span>
                <span className="block text-[10px] font-mono text-parch-dim">{s.dead ? 'respawning\u2026' : `Lv ${m.level} \u00b7 ${s.hp}/${m.hp}`}</span>
                <StyleBadge monsterId={s.monsterId} attack={attackStyle} />
              </span>
            </button>
          );
        })}
      </div>

      {gathering && gatherNode && (
        <Panel>
          <div className="flex items-center gap-2">
            <ItemIcon id={gatherNode.product} size={30} />
            <div className="flex-1 min-w-0">
              <div className="text-sm truncate">
                {SKILL_NAMES[gatherNode.skill]}: {gatherNode.name}
              </div>
              <div className="text-[10px] font-mono text-parch-dim truncate">
                {gatherNode.skill === 'mining'
                  ? pick
                    ? `${pick.name} · ${pick.speed}x speed`
                    : 'No pickaxe!'
                  : 'Tap ground to walk away'}
              </div>
              <Bar value={game.progress} max={1} color="#d4a843" back="#1a1714" height={6} />
            </div>
            <button className="btn btn-red" onClick={game.stopActivity}>
              Stop
            </button>
          </div>
        </Panel>
      )}

      {/* Status & actions */}
      <Panel>
        <div className="flex items-center gap-2 mb-2">
          <UiIcon name="heart" size={16} />
          <div className="flex-1 flex flex-col gap-1">
            <Bar value={player.hp} max={mhp} height={14} label={`${player.hp} / ${mhp}`} />
            <ManaBar player={player} height={12} />
          </div>
          {target && (
            <div className="flex-1">
              <Bar value={target.hp} max={getMonster(target.monsterId).hp} height={14} label={getMonster(target.monsterId).name} />
            </div>
          )}
        </div>
        {target && <TriangleIndicator monsterId={target.monsterId} attack={attackStyle} />}
        <div className="grid grid-cols-3 gap-1.5 mb-2">
          {(Object.keys(STYLE_INFO) as CombatStyle[]).map((st) => (
            <button
              key={st}
              className={`btn text-xs px-1 flex flex-col items-center justify-center leading-tight ${player.combatStyle === st ? 'btn-active' : ''}`}
              onClick={() => game.setPlayer((p) => ({ ...p, combatStyle: st }))}
            >
              <span>{STYLE_INFO[st].label}</span>
              <span className="text-[9px] text-parch-dim font-normal">{STYLE_INFO[st].desc}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-1.5 flex-wrap items-center">
          <Toggle on={player.autoEat} onChange={(v) => game.setPlayer((p) => ({ ...p, autoEat: v }))} label="Auto-Eat <40%" />
          <Toggle on={game.autoFight} onChange={game.setAutoFight} label="Auto-Fight" />
          <Toggle on={game.autoLoot} onChange={game.setAutoLoot} label="Auto-Loot" />
          <button className="btn btn-red ml-auto flex items-center gap-1" onClick={game.flee} disabled={!fighting}>
            <UiIcon name="run" size={18} /> Flee
          </button>
        </div>
        <div className="mt-2 text-[11px] font-mono text-parch-dim">
          {attackStyle === 'ranged'
            ? <>Bow max hit {rangedMaxHit(player)} · XP → ranged</>
            : <>Max hit {maxHit(playerMelee(player))} · Style XP → {STYLE_INFO[player.combatStyle].skill}</>}
        </div>
      </Panel>

      {/* One-tap spells */}
      <Panel
        title="Spells"
        right={<span className="text-[10px] text-parch-dim">{fighting ? 'tap to cast' : 'tap to cast · auto-targets'}</span>}
      >
        <SpellBar player={player} onCast={(id) => game.castCombatSpell(id, { autoTarget: true })} cooldownUntil={game.spellCooldownUntil} cooldownMs={SPELL_COOLDOWN_MS} />
      </Panel>

      {/* Food */}
      <Panel title="Food" right={<span className="text-xs text-parch-dim">tap to eat</span>}>
        {foods.length === 0 ? (
          <p className="text-sm text-parch-dim">No food in your inventory. Cook some fish or buy bread at the store.</p>
        ) : (
          <div className="flex gap-1.5 flex-wrap">
            {foods.map((f) => (
              <button key={f.id} className="btn flex items-center gap-1 px-2" onClick={() => game.eat(f.slot)}>
                <ItemIcon id={f.id} size={26} />
                <span className="text-xs">
                  {getItem(f.id).name} <span className="text-heal">+{getItem(f.id).heal}</span> <span className="text-parch-dim">×{f.count}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      <ChatBox messages={game.messages} />

      {game.activeNpcId && (
        <NpcDialogueSheet
          key={game.activeNpcId}
          npcId={game.activeNpcId}
          player={player}
          onClose={game.closeNpc}
          onAccept={game.acceptQuest}
          onTurnIn={game.turnInQuest}
          onOpenShop={game.activeNpcId === 'borin' ? () => goTo('gear') : undefined}
          onOpenBank={game.activeNpcId === 'maren' ? () => goTo('bag') : undefined}
          onOpenSmithing={game.activeNpcId === 'borin' && onStation ? () => {
            game.closeNpc();
            onStation('anvil');
          } : undefined}
          onSlayerTask={game.activeNpcId === 'master_thorne' ? game.takeSlayerTask : undefined}
          onBuySlayer={game.activeNpcId === 'master_thorne' ? (id) => game.buySlayerItem(id) : undefined}
        />
      )}
      {showQuests && <QuestsModal player={player} onClose={() => setShowQuests(false)} />}
      {travelOpen && <FastTravelSheet game={game} onClose={() => setTravelOpen(false)} />}
    </div>
  );
}

/** Target's style / weakness with your weapon's and your spells' combat-triangle standing. */
function TriangleIndicator({ monsterId, attack }: { monsterId: string; attack: AttackStyle }) {
  const m = getMonster(monsterId);
  const weapon = RELATION_UI[combatTriangleModifier(attack, m.combatStyle).relation];
  const spells = RELATION_UI[combatTriangleModifier('magic', m.combatStyle).relation];
  return (
    <div className="flex items-center gap-1.5 mb-2 text-[11px] font-mono flex-wrap" data-testid="triangle-indicator">
      <span className="px-1.5 py-0.5 rounded border border-edge bg-black/30">
        {STYLE_NAME[m.combatStyle]} · Weak: <span className="text-gold">{STYLE_NAME[monsterWeakness(m.combatStyle)]}</span>
      </span>
      <span className={`px-1.5 py-0.5 rounded border border-edge bg-black/30 ${weapon.cls}`} data-relation={combatTriangleModifier(attack, m.combatStyle).relation}>
        {weapon.glyph} {STYLE_NAME[attack]}: {weapon.label}
      </span>
      <span className={`px-1.5 py-0.5 rounded border border-edge bg-black/30 ${spells.cls}`}>
        {spells.glyph} Spells: {spells.short}
      </span>
    </div>
  );
}
