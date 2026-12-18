import { useEffect, useRef } from 'react';
import { getMonster } from '../engine/monsters.ts';
import { TIER_INFO } from '../engine/items.ts';
import { FxLayer } from '../world/fx.ts';
import { PLAYER_KEY } from '../world/constants.ts';
import { resourcesFor, type SceneZone } from '../world/navigation.ts';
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
      } else if (ev.kind !== 'death' && ev.kind !== 'revive') layer.spawn(ev);
    }
  }, [props.fx]);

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
  const monsters = props.entities.filter((e) => e.kind === 'monster');
  const allies = props.entities.filter((e) => e.kind === 'ally');
  const weapon = props.player.gear.weapon ? TIER_INFO[props.player.gear.weapon].color : '#8a8a8a';
  anim.current.clear();

  const hpBar = (hp: number, max: number) => (
    <div className="w-full h-1.5 bg-crimson border border-black mt-1">
      <div className="h-full bg-[#36b53a] transition-[width] duration-200" style={{ width: `${Math.max(0, (hp / Math.max(1, max)) * 100)}%` }} />
    </div>
  );

  return (
    <div ref={rootRef} className="relative w-full h-full overflow-hidden select-none" style={{ background: BACKDROPS[props.zone] }}>
      <div className="absolute inset-0 flex flex-col justify-between gap-1 pt-5 pb-3 overflow-hidden">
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
