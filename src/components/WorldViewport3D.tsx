import { useEffect, useRef, useState } from 'react';
import { FxLayer } from '../world/fx.ts';
import { PLAYER_KEY, SceneManager } from '../world/SceneManager.ts';
import type { ViewportProps } from './viewportTypes.ts';
import { UiIcon } from './Icons.tsx';
import { NPCS } from '../engine/questData.ts';
import { getZoneGates, getZoneNpcs, getZoneStations, worldGates, worldNpcs, worldStations } from '../world/navigation.ts';
import { isOverworldZone } from '../world/overworld.ts';

function uniqueBy<T>(list: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
}
import { gateLabel, NpcMarkerBadge } from './npcUi.tsx';
import Minimap, { MINIMAP_SIZE, type MinimapFrame } from './Minimap.tsx';

/**
 * Three.js world view with HTML overlays (hitsplats, XP drops, HP bars, names)
 * projected from 3D positions every frame.
 */
export default function WorldViewport3D(props: ViewportProps & { onError: (e: unknown) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fxRootRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const fxLayerRef = useRef<FxLayer | null>(null);
  const lastFxId = useRef(props.fx.length ? props.fx[props.fx.length - 1].id : 0);
  const propsRef = useRef(props);
  propsRef.current = props;
  const barRefs = useRef(new Map<string, HTMLDivElement>());
  /** Floating NPC nameplates / gate labels: element + anchor height fraction. */
  const tagRefs = useRef(new Map<string, { el: HTMLElement; h: number }>());
  const [ready, setReady] = useState(false);

  // Create / dispose the scene once.
  useEffect(() => {
    const host = hostRef.current!;
    let sm: SceneManager;
    try {
      const free = !!propsRef.current.onGround;
      sm = new SceneManager(host, {
        onPick: (key) => propsRef.current.onTarget(key),
        onGate: (id) => propsRef.current.onGate?.(id),
        onNpc: (id) => propsRef.current.onNpc?.(id),
        onResource: free ? (key) => propsRef.current.onResource?.(key) : undefined,
        onGround: free ? (x, z) => propsRef.current.onGround?.(x, z) : undefined,
        onArrive: (key) => propsRef.current.onArrive?.(key),
        onLootPickup: (key) => {
          const { onLoot, onArrive } = propsRef.current;
          if (onLoot) onLoot(key);
          else onArrive?.(key);
        },
        onStation: free ? (kind) => propsRef.current.onStation?.(kind) : undefined,
        onRegionChange: (zone) => propsRef.current.onRegionChange?.(zone),
        walkToTarget: propsRef.current.walkToTarget,
      });
    } catch (e) {
      propsRef.current.onError(e);
      return;
    }
    const canvas = sm.renderer.domElement;
    const onLost = (ev: Event) => {
      ev.preventDefault();
      propsRef.current.onError(new Error('WebGL context lost'));
    };
    canvas.addEventListener('webglcontextlost', onLost);
    sceneRef.current = sm;
    const fxl = new FxLayer(fxRootRef.current!);
    fxLayerRef.current = fxl;
    const tmp = { x: 0, y: 0, visible: false };
    const off = sm.onFrame(() => {
      fxl.update((anchor, out, h) => sm.project(anchor, out, h));
      for (const [key, el] of barRefs.current) {
        sm.project(key, tmp, 1.08);
        if (!tmp.visible) {
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = 'visible';
        el.style.transform = `translate(${tmp.x}px, ${tmp.y}px) translate(-50%, -100%)`;
      }
      for (const [key, { el, h }] of tagRefs.current) {
        sm.project(key, tmp, h);
        if (!tmp.visible) {
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = 'visible';
        el.style.transform = `translate(${tmp.x}px, ${tmp.y}px) translate(-50%, -100%)`;
      }
    });
    // Tell the game loop a live 3D scene is walking the player (so actions wait for real arrival);
    // a hidden page pauses the render loop, so report inactive then and actions start right away.
    const report = () => propsRef.current.onSceneActive?.(!document.hidden);
    report();
    document.addEventListener('visibilitychange', report);
    setReady(true);
    return () => {
      document.removeEventListener('visibilitychange', report);
      if (sm.sceneMode === 'overworld') propsRef.current.onRememberPos?.(sm.playerPosition);
      propsRef.current.onSceneActive?.(false);
      off();
      canvas.removeEventListener('webglcontextlost', onLost);
      fxl.clear();
      sm.dispose();
      sceneRef.current = null;
      fxLayerRef.current = null;
    };
  }, []);

  // Fast travel / Home Teleport: runs before the zone sync below, so the hero is already standing in the
  // target region when setZone sees it (no double move). A request seen at mount is not replayed.
  const lastTeleport = useRef(props.teleport?.id ?? 0);
  useEffect(() => {
    const sm = sceneRef.current;
    const tp = props.teleport;
    if (!sm || !tp || tp.id <= lastTeleport.current) return;
    lastTeleport.current = tp.id;
    if (sm.sceneMode === 'overworld') sm.teleportTo(tp.to);
  }, [props.teleport, ready]);

  // Sync declarative props into the scene.
  useEffect(() => {
    const sm = sceneRef.current;
    if (!sm) return;
    sm.setZone(props.zone, props.spawnGateId, propsRef.current.worldPos?.() ?? null);
  }, [props.zone, props.spawnGateId, ready]);

  useEffect(() => {
    sceneRef.current?.setPlayerGear(props.player.gear);
  }, [props.player.gear, ready]);

  useEffect(() => {
    sceneRef.current?.setEntities(props.entities);
  }, [props.entities, ready]);

  useEffect(() => {
    sceneRef.current?.setGroundLoot(props.groundLoot ?? []);
  }, [props.groundLoot, ready, props.zone]);

  useEffect(() => {
    sceneRef.current?.setTarget(props.targetKey);
  }, [props.targetKey, ready, props.entities]);

  const actSpot = props.activity?.spot;
  const actKind = props.activity?.action;
  useEffect(() => {
    sceneRef.current?.setActivity(actSpot && actKind ? { spot: actSpot, action: actKind } : null);
  }, [actSpot, actKind, ready, props.zone]);

  // Consume new fx events.
  useEffect(() => {
    const sm = sceneRef.current;
    const fxl = fxLayerRef.current;
    if (!sm || !fxl) return;
    for (const ev of props.fx) {
      if (ev.id <= lastFxId.current) continue;
      lastFxId.current = ev.id;
      if (ev.kind === 'swing') sm.playAttack(ev.anchor);
      else if (ev.kind === 'hurt') sm.playHurt(ev.anchor);
      else if (ev.kind === 'death') sm.playDeath(ev.anchor);
      else if (ev.kind === 'revive') sm.revive(ev.anchor);
      else if (ev.kind === 'node') sm.pulseNode(ev.anchor);
      else if (ev.kind === 'arrow') {
        if (ev.arrowVfx) sm.playArrow(ev.arrowVfx.targetKey, { hit: ev.arrowVfx.hit, relation: ev.arrowVfx.relation });
      } else if (ev.kind === 'lootBeam') {
        if (ev.lootBeam?.rare) sm.playLootBeam(ev.lootBeam.anchor);
      } else {
        if (ev.spellVfx) sm.playSpell(ev.spellVfx.spellId, ev.spellVfx.targetKey);
        fxl.spawn(ev);
      }
    }
  }, [props.fx, ready]);

  const sampleMinimap = (): MinimapFrame | null => {
    const sm = sceneRef.current;
    return sm ? { ...sm.minimapState(), yaw: sm.cameraYaw } : null;
  };

  // v5: the overworld shows every region's NPCs / stations / gates (projected; hidden when their chunk is).
  const overworld = isOverworldZone(props.zone);
  const npcTags = overworld ? uniqueBy(worldNpcs(), (n) => n.npcId) : getZoneNpcs(props.zone);
  const stationTags = overworld ? worldStations().map((s) => s.item) : getZoneStations(props.zone);
  const gateTags = overworld ? worldGates().map((g) => g.item) : getZoneGates(props.zone);

  const bars = [
    ...props.entities.filter((e) => !e.dead).map((e) => ({ key: e.key, name: e.name, hp: e.hp, maxHp: e.maxHp, level: e.level, ally: e.kind === 'ally' })),
    { key: PLAYER_KEY, name: props.player.name, hp: props.player.hp, maxHp: props.player.maxHp, level: undefined, ally: true },
  ];

  return (
    <div className="relative w-full h-full overflow-hidden select-none">
      <div ref={hostRef} className="absolute inset-0" />
      <div ref={overlayRef} className="absolute inset-0 pointer-events-none">
        {bars.map((b) => (
          <div
            key={b.key}
            ref={(el) => {
              if (el) barRefs.current.set(b.key, el);
              else barRefs.current.delete(b.key);
            }}
            className="absolute left-0 top-0 flex flex-col items-center"
            style={{ visibility: 'hidden' }}
          >
            {b.key !== PLAYER_KEY && (
              <div className="nametag" style={{ position: 'static', color: b.ally ? '#9fe0a0' : '#f6e27a' }}>
                {b.name}
                {b.level ? <span className="opacity-80"> (lvl {b.level})</span> : null}
              </div>
            )}
            <div className="hpbar-overhead" style={{ position: 'static' }}>
              <div style={{ width: `${Math.max(0, Math.min(100, (b.hp / Math.max(1, b.maxHp)) * 100))}%` }} />
            </div>
          </div>
        ))}
        {npcTags.map((n) => (
          <div
            key={`npc:${n.npcId}`}
            ref={(el) => {
              if (el) tagRefs.current.set(`npc:${n.npcId}`, { el, h: 1.12 });
              else tagRefs.current.delete(`npc:${n.npcId}`);
            }}
            className="absolute left-0 top-0 flex flex-col items-center"
            style={{ visibility: 'hidden' }}
            data-testid={`npc-tag-${n.npcId}`}
          >
            <NpcMarkerBadge marker={props.npcMarkers?.[n.npcId]} />
            <div className="npc-plate">
              {NPCS[n.npcId].name}
              <small>{NPCS[n.npcId].title}</small>
            </div>
          </div>
        ))}
        {props.onStation &&
          stationTags.map((st) => (
            <button
              key={st.key}
              ref={(el) => {
                if (el) tagRefs.current.set(st.key, { el, h: 1 });
                else tagRefs.current.delete(st.key);
              }}
              className="station-label absolute left-0 top-0"
              style={{ visibility: 'hidden' }}
              onClick={() => sceneRef.current?.tapStation(st.key)}
              aria-label={`Use the ${st.label}`}
              data-testid={`station-tag-${st.kind}`}
            >
              {st.kind === 'furnace' ? '\u{1F525}' : '\u2692\uFE0F'} {st.label}
            </button>
          ))}
        {(props.groundLoot ?? []).map((l) => (
          <button
            key={l.key}
            ref={(el) => {
              if (el) tagRefs.current.set(l.key, { el, h: 1 });
              else tagRefs.current.delete(l.key);
            }}
            className={`loot-label absolute left-0 top-0 ${l.rare ? 'loot-label-rare' : ''}`}
            style={{ visibility: 'hidden' }}
            onClick={() => sceneRef.current?.tapLoot(l.key)}
            aria-label={`Pick up ${l.label}`}
          >
            {l.rare ? '\u2728 ' : ''}
            {l.label}
          </button>
        ))}
        {props.onGate &&
          gateTags.map((g) => (
            <button
              key={`gate:${g.id}`}
              ref={(el) => {
                if (el) tagRefs.current.set(`gate:${g.id}`, { el, h: 1 });
                else tagRefs.current.delete(`gate:${g.id}`);
              }}
              className="gate-label absolute left-0 top-0"
              style={{ visibility: 'hidden' }}
              onClick={() => sceneRef.current?.tapGate(g.id)}
              aria-label={`Travel to ${g.label}`}
            >
              {gateLabel(g)}
            </button>
          ))}
        <div ref={fxRootRef} className="absolute inset-0" />
      </div>
      {props.onGround && <Minimap zone={props.zone} sample={sampleMinimap} />}
      <button
        className="absolute right-2 w-11 h-11 rounded-md bg-black/45 border border-edge text-parch flex items-center justify-center"
        style={{ top: props.onGround ? MINIMAP_SIZE + 14 : 8 }}
        onClick={() => sceneRef.current?.resetCamera()}
        aria-label="Reset camera"
        title="Reset camera"
      >
        <UiIcon name="camera" size={20} />
      </button>
      <div className="absolute bottom-2.5 left-2 text-[10px] font-mono text-parch/60 pointer-events-none">{props.onGround ? 'drag to rotate · tap to walk / fight / gather' : 'drag to rotate · tap to target'}</div>
      {props.progress !== undefined && (
        <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-black/60">
          <div className="h-full bg-gold" style={{ width: `${Math.round(props.progress * 100)}%`, transition: 'width 0.1s linear' }} />
        </div>
      )}
    </div>
  );
}
