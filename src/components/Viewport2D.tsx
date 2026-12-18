import { useEffect, useRef } from 'react';
import { getMonster } from '../engine/monsters.ts';
import { TIER_INFO } from '../engine/items.ts';
import { FxLayer } from '../world/fx.ts';
import { PLAYER_KEY } from '../world/constants.ts';
import { getZoneGates, getZoneNpcs, getZoneStations, resourcesFor, type SceneZone } from '../world/navigation.ts';
import { NPCS } from '../engine/questData.ts';
import { SPELL_MAP } from '../engine/magic.ts';
import type { ArrowVfx, SpellVfx } from '../world/fx.ts';
import { SHEET_ANCHOR } from './ItemActionSheet.tsx';
import { gateLabel, NpcMarkerBadge } from './npcUi.tsx';
import { GATHER_NODES } from '../engine/skilling.ts';
import { AdventurerGlyph, ItemIcon, MonsterGlyph } from './Icons.tsx';
import type { ViewportProps } from './viewportTypes.ts';

const BACKDROPS: Record<SceneZone, string> = {
  farm: 'linear-gradient(180deg, #8ec5e8 0%, #b8d8e8 35%, #5a9a3a 36%, #3f7a2a 100%)',
  woods: 'linear-gradient(180deg, #1e2a22 0%, #2a3a2a 35%, #2f4a24 36%, #1e3218 100%)',
  crypt: 'linear-gradient(180deg, #120e18 0%, #2a2238 35%, #3a3840 36%, #22202a 100%)',
  peak: 'linear-gradient(180deg, #2a0e08 0%, #5a1a0a 35%, #251f20 36%, #140f10 100%)',
  vault: 'linear-gradient(180deg, #120c06 0%, #3a2a14 35%, #4a3e30 36%, #2a2218 100%)',
};

/** Crisp 2D fallback with the same targeting, hitsplats, XP drops and timer bar. */
export default function Viewport2D(props: ViewportProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fxRootRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const fxLayer = useRef<FxLayer | null>(null);
  const lastFxId = useRef(props.fx.length ? props.fx[props.fx.length - 1].id : 0);
  const anim = useRef(new Map<string, string>());

  useEffect(() => {
    const layer = new FxLayer(fxRootRef.current!);
    fxLayer.current = layer;
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const root = rootRef.current;
      if (!root) return;
      const rr = root.getBoundingClientRect();
      layer.update((anchor, out, h) => {
        const el = cardRefs.current.get(anchor);
        if (!el) {
          out.visible = false;
          return;
        }
        const r = el.getBoundingClientRect();
        out.x = r.left - rr.left + r.width / 2;
        out.y = r.top - rr.top + r.height * (1 - Math.min(1, h) * 0.75);
        out.visible = true;
      });
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      layer.clear();
    };
  }, []);

  useEffect(() => {
    const layer = fxLayer.current;
    if (!layer) return;
    for (const ev of props.fx) {
      if (ev.id <= lastFxId.current) continue;
      lastFxId.current = ev.id;
      if (ev.kind === 'swing' || ev.kind === 'hurt') {
        const el = cardRefs.current.get(ev.anchor)?.querySelector('[data-sprite]') as HTMLElement | null;
        if (el) {
          el.classList.remove('shake');
          void el.offsetWidth;
          el.classList.add('shake');
        }
      } else if (ev.kind === 'node') {
        const el = cardRefs.current.get(ev.anchor)?.querySelector('[data-sprite]') as HTMLElement | null;
        if (el) {
          el.classList.remove('shake');
          void el.offsetWidth;
          el.classList.add('shake');
        }
      } else if (ev.kind === 'arrow') {
        if (ev.arrowVfx) playArrow2D(ev.arrowVfx);
      } else if (ev.kind === 'lootBeam') {
        if (ev.lootBeam?.rare) playBeam2D(ev.lootBeam.anchor);
      } else if (ev.kind !== 'death' && ev.kind !== 'revive' && ev.kind !== 'teleport') {
        if (ev.spellVfx) playSpell2D(ev.spellVfx);
        layer.spawn(ev);
      }
    }
  }, [props.fx]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Clean 2D spell feedback: an orb flies from the hero to the target card (lightning strikes from above), then bursts. */
  function playSpell2D(v: SpellVfx) {
    const root = rootRef.current;
    const fxRoot = fxRootRef.current;
    const target = cardRefs.current.get(v.targetKey);
    const hero = cardRefs.current.get(PLAYER_KEY);
    if (!root || !fxRoot || !target) return;
    const rr = root.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const tx = tr.left - rr.left + tr.width / 2;
    const ty = tr.top - rr.top + tr.height / 2;
    const hr = hero?.getBoundingClientRect();
    const hx = hr ? hr.left - rr.left + hr.width / 2 : tx;
    const hy = hr ? hr.top - rr.top + hr.height / 3 : ty + 120;
    const color = SPELL_MAP[v.spellId]?.color ?? '#7c6cf0';
    const els: HTMLElement[] = [];
    const add = (cls: string, style: Record<string, string>) => {
      const el = document.createElement('div');
      el.className = cls;
      el.dataset.spell = v.spellId;
      el.style.setProperty('--spell', color);
      for (const [k, val] of Object.entries(style)) el.style.setProperty(k, val);
      fxRoot.appendChild(el);
      els.push(el);
    };
    if (v.spellId === 'lightning_bolt') add('spell2d-bolt', { left: `${tx}px`, height: `${ty}px` });
    else add('spell2d', { left: `${tx}px`, top: `${ty}px`, '--dx': `${hx - tx}px`, '--dy': `${hy - ty}px` });
    add('spell2d-burst', { left: `${tx}px`, top: `${ty}px` });
    setTimeout(() => els.forEach((e) => e.remove()), 1000);
  }

  /** Centre of a card relative to the viewport root (null if it isn't rendered). */
  function cardCenter(key: string, yFrac = 0.5) {
    const root = rootRef.current;
    const el = cardRefs.current.get(key);
    if (!root || !el) return null;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { x: r.left - rr.left + r.width / 2, y: r.top - rr.top + r.height * yFrac };
  }

  /** Crisp 2D arrow: a fletched shaft streaks from the hero card to the target card. */
  function playArrow2D(v: ArrowVfx) {
    const fxRoot = fxRootRef.current;
    const to = cardCenter(v.targetKey);
    const from = cardCenter(PLAYER_KEY, 0.35);
    if (!fxRoot || !to) return;
    const fx = from ?? { x: to.x, y: to.y + 140 };
    const el = document.createElement('div');
    el.className = `arrow2d${v.relation === 'advantage' ? ' arrow2d-hot' : ''}`;
    el.dataset.arrow = v.hit ? 'hit' : 'miss';
    el.style.left = `${to.x}px`;
    el.style.top = `${to.y}px`;
    el.style.setProperty('--dx', `${fx.x - to.x}px`);
    el.style.setProperty('--dy', `${fx.y - to.y}px`);
    el.style.setProperty('--rot', `${Math.atan2(to.y - fx.y, to.x - fx.x)}rad`);
    fxRoot.appendChild(el);
    setTimeout(() => el.remove(), 420);
  }

  /** Rare drop in 2D: a tall gold/violet beam rises over the drop's card for ~4 s. */
  function playBeam2D(anchor: string) {
    const fxRoot = fxRootRef.current;
    const at = cardCenter(anchor, 0.9) ?? cardCenter(PLAYER_KEY, 0.9);
    if (!fxRoot || !at) return;
    const el = document.createElement('div');
    el.className = 'beam2d';
    el.style.left = `${at.x}px`;
    el.style.height = `${Math.max(40, at.y)}px`;
    fxRoot.appendChild(el);
    setTimeout(() => el.remove(), 4100);
  }

  // No walking in 2D: the player is "there" as soon as a target / node is chosen.
  const onArrive = props.onArrive;
  const spot = props.activity?.spot;
  useEffect(() => {
    if (props.targetKey) onArrive?.(props.targetKey);
  }, [props.targetKey, onArrive]);
  useEffect(() => {
    if (spot) onArrive?.(spot);
  }, [spot, onArrive]);

  const resources = props.onResource ? resourcesFor(props.zone) : [];
  const gates = props.onGate ? getZoneGates(props.zone) : [];
  const npcs = props.onNpc ? getZoneNpcs(props.zone) : [];
  const stations = props.onStation ? getZoneStations(props.zone) : [];
  // The overworld keeps every region's piles; the 2D view only offers this region's.
  const loot = (props.groundLoot ?? []).filter((l) => !l.zone || l.zone === props.zone);
  const monsters = props.entities.filter((e) => e.kind === 'monster');
  const allies = props.entities.filter((e) => e.kind === 'ally');
  const weapon = props.player.gear.bow ?? (props.player.gear.weapon ? TIER_INFO[props.player.gear.weapon].color : '#8a8a8a');
  anim.current.clear();

  const hpBar = (hp: number, max: number) => (
    <div className="w-full h-1.5 bg-crimson border border-black mt-1">
      <div className="h-full bg-[#36b53a] transition-[width] duration-200" style={{ width: `${Math.max(0, (hp / Math.max(1, max)) * 100)}%` }} />
    </div>
  );

  return (
    <div
      ref={rootRef}
      className="viewport-2d relative w-full h-full overflow-hidden select-none"
      style={{ background: BACKDROPS[props.zone], minHeight: 'inherit' }}
      data-testid="viewport-2d"
    >
      {/* In-flow scroller: the host panel grows to fit (see `.world-viewport` in index.css); if it
          is fixed-height (Party Quest, no :has support) the content scrolls instead of clipping
          NPCs, gates and resource buttons on small phones (375×667). */}
      <div className="viewport-2d-scroll relative h-full overflow-y-auto overscroll-contain scroll-thin">
      <div className="min-h-full flex flex-col justify-between gap-1 pt-5 pb-3">
      <div className="flex justify-center gap-2 px-2 flex-wrap">
        {monsters.map((m) => {
          const def = m.monsterId ? getMonster(m.monsterId) : null;
          const selected = props.targetKey === m.key;
          return (
            <button
              key={m.key}
              ref={(el) => {
                if (el) cardRefs.current.set(m.key, el);
                else cardRefs.current.delete(m.key);
              }}
              disabled={m.dead}
              onClick={() => props.onTarget(m.key)}
              className={`relative flex flex-col items-center p-1 rounded-md min-w-[76px] ${selected ? 'bg-gold/20 ring-2 ring-gold' : 'bg-black/25'} ${m.dead ? 'opacity-25' : ''}`}
            >
              <span className="nametag" style={{ position: 'static' }}>
                {m.name}
                {m.level ? ` (${m.level})` : ''}
              </span>
              <div data-sprite className={def?.boss ? '' : 'bob'}>
                {def && <MonsterGlyph shape={def.shape} color={def.color} size={def.boss ? 84 : 60} />}
              </div>
              {hpBar(m.hp, m.maxHp)}
            </button>
          );
        })}
      </div>
      {(gates.length > 0 || npcs.length > 0) && (
        <div className="flex justify-center gap-1.5 px-2 flex-wrap" {...SHEET_ANCHOR}>
          {gates.filter((g) => g.side === 'west' || g.side === 'south').map((g) => (
            <button key={g.id} className="gate-label min-h-[44px]" onClick={() => props.onGate?.(g.id)} aria-label={`Travel to ${g.label}`} data-testid="gate-2d">
              {gateLabel(g)}
            </button>
          ))}
          {npcs.map((n) => (
            <button
              key={n.npcId}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 min-h-[44px] text-left bg-black/40 border border-gold/40"
              onClick={() => props.onNpc?.(n.npcId)}
              aria-label={`Talk to ${NPCS[n.npcId].name}`}
              data-testid="npc-2d"
            >
              <NpcMarkerBadge marker={props.npcMarkers?.[n.npcId]} size="sm" />
              <span className="npc-plate">
                {NPCS[n.npcId].name}
                <small>{NPCS[n.npcId].title}</small>
              </span>
            </button>
          ))}
          {gates.filter((g) => g.side === 'east' || g.side === 'north').map((g) => (
            <button key={g.id} className="gate-label min-h-[44px]" onClick={() => props.onGate?.(g.id)} aria-label={`Travel to ${g.label}`} data-testid="gate-2d">
              {gateLabel(g)}
            </button>
          ))}
        </div>
      )}
      {(stations.length > 0 || loot.length > 0) && (
        <div className="flex justify-center gap-1.5 px-2 flex-wrap">
          {stations.map((st) => (
            <button
              key={st.key}
              className="flex items-center gap-1 rounded-md px-2 py-1 min-h-[44px] text-[11px] bg-black/40 border border-[#ff8a30]/60 text-parch"
              onClick={() => props.onStation?.(st.kind)}
              aria-label={`Use the ${st.label}`}
              data-testid={`station-2d-${st.kind}`}
            >
              <span aria-hidden>{st.kind === 'furnace' ? '\u{1F525}' : '\u2692\uFE0F'}</span>
              {st.label}
            </button>
          ))}
          {loot.map((l) => (
            <button
              key={l.key}
              ref={(el) => {
                if (el) cardRefs.current.set(l.key, el);
                else cardRefs.current.delete(l.key);
              }}
              className={`flex items-center gap-1 rounded-md px-2 py-1 min-h-[44px] max-w-[46%] text-[11px] text-left bg-black/45 border ${l.rare ? 'loot-card-rare text-[#e8d0ff]' : 'border-gold/50 text-gold'}`}
              onClick={() => props.onLoot?.(l.key)}
              aria-label={`Pick up ${l.label}`}
              data-testid="loot-2d"
            >
              <span aria-hidden>{l.rare ? '\u2728' : '\u{1F4B0}'}</span>
              <span className="truncate">{l.label}</span>
            </button>
          ))}
        </div>
      )}
      {resources.length > 0 && (
        <div className="flex justify-center gap-1.5 px-2 flex-wrap">
          {resources.map((r) => {
            const node = GATHER_NODES[r.nodeId];
            const active = spot === r.key;
            return (
              <button
                key={r.key}
                ref={(el) => {
                  if (el) cardRefs.current.set(r.key, el);
                  else cardRefs.current.delete(r.key);
                }}
                onClick={() => props.onResource?.(r.key)}
                className={`flex items-center gap-1 rounded-md px-1.5 py-1 min-h-[44px] text-[10px] leading-tight text-left ${active ? 'bg-gold/25 ring-2 ring-gold' : 'bg-black/35'}`}
                aria-label={`${r.kind === 'tree' ? 'Chop' : r.kind === 'rock' ? 'Mine' : 'Fish'} ${node.name}`}
              >
                <span data-sprite className={active ? 'bob' : ''}>
                  <ItemIcon id={node.product} size={24} />
                </span>
                <span className="text-parch">
                  {node.name}
                  <span className="block text-parch/60 font-mono">Lv {node.level}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="flex justify-center items-end gap-3">
        {allies.map((a) => (
          <div
            key={a.key}
            ref={(el) => {
              if (el) cardRefs.current.set(a.key, el);
              else cardRefs.current.delete(a.key);
            }}
            className={`flex flex-col items-center w-[64px] ${a.dead ? 'opacity-30 grayscale' : ''}`}
          >
            <span className="nametag" style={{ position: 'static', color: '#9fe0a0' }}>{a.name}</span>
            <div data-sprite>
              <AdventurerGlyph size={50} color={a.role === 'tank' ? '#7a2a2a' : a.role === 'healer' ? '#e8e0f0' : '#3a6a3a'} weapon={a.tier ? TIER_INFO[a.tier].color : '#8a8a8a'} />
            </div>
            {hpBar(a.hp, a.maxHp)}
          </div>
        ))}
        <div
          ref={(el) => {
            if (el) cardRefs.current.set(PLAYER_KEY, el);
            else cardRefs.current.delete(PLAYER_KEY);
          }}
          className="flex flex-col items-center w-[72px]"
        >
          <span className="nametag" style={{ position: 'static', color: '#fff' }}>{props.player.name}</span>
          <div data-sprite>
            <AdventurerGlyph size={60} weapon={weapon} />
          </div>
          {hpBar(props.player.hp, props.player.maxHp)}
        </div>
      </div>
      </div>
      </div>
      <div ref={fxRootRef} className="absolute inset-0 pointer-events-none" />
      <div className="absolute top-1.5 left-2 text-[10px] font-mono text-parch/70 pointer-events-none">2D mode</div>
      {props.progress !== undefined && (
        <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-black/60">
          <div className="h-full bg-gold" style={{ width: `${Math.round(props.progress * 100)}%`, transition: 'width 0.1s linear' }} />
        </div>
      )}
    </div>
  );
}
