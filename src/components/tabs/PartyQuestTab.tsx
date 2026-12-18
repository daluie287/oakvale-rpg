import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { firstFoodSlot, HP_XP_PER_DAMAGE, STYLE_INFO, XP_PER_DAMAGE } from '../../engine/combat.ts';
import { grantPQLoot } from '../../engine/economy.ts';
import { removeAt, removeItem } from '../../engine/inventory.ts';
import { getItem, type TierId } from '../../engine/items.ts';
import { getMonster } from '../../engine/monsters.ts';
import { gearBonuses, grantXp, level, maxHp, type Player } from '../../engine/player.ts';
import {
  aiCompanion, applyPQAction, BOSS, createPQ, PQ_EAT_COOLDOWN_MS, PQ_STAGES, pqShouldAutoEat, pqTick, rollPQLoot,
  type PQEvent, type PQLoot, type PQMemberInit, type PQState,
} from '../../engine/pq.ts';
import { TICK_MS } from '../../engine/combat.ts';
import { SKILL_SHORT, type SkillId } from '../../engine/xp.ts';
import { gearTints, type GameApi } from '../../game/useGameState.ts';
import { wsUrl } from '../../lib/api.ts';
import type { Session } from '../../lib/storage.ts';
import { makeFx, type FxEvent } from '../../world/fx.ts';
import { PLAYER_KEY } from '../../world/constants.ts';
import { ItemIcon, CoinsIcon } from '../Icons.tsx';
import { Bar, Modal, Panel, Toggle } from '../ui.tsx';
import Viewport from '../Viewport.tsx';
import type { ViewEntity } from '../viewportTypes.ts';

interface RoomView {
  code: string;
  hostId: string;
  phase: 'lobby' | 'running' | 'ended';
  members: { id: string; name: string; ready: boolean; isHost: boolean; combat: number }[];
}

function memberFromPlayer(p: Player, id: string): PQMemberInit {
  const w = p.equipment.weapon ? (getItem(p.equipment.weapon).tier as TierId | undefined) : undefined;
  return {
    id, name: p.name, role: 'fighter', isAI: false, maxHp: maxHp(p),
    attack: level(p, 'attack'), strength: level(p, 'strength'), defence: level(p, 'defence'), bonuses: gearBonuses(p), tier: w,
  };
}

/** Remove one `id` from the bag, preferring `slot` (the bag may have changed since the click). */
function consumeFood(p: Player, slot: number, id: string): Player {
  if (p.inventory[slot]?.id === id) return { ...p, inventory: removeAt(p.inventory, slot, 1).inv };
  const r = removeItem(p.inventory, id, 1);
  return r.removed > 0 ? { ...p, inventory: r.inv } : p;
}

/** How long to wait for the server's `ate` acknowledgement before allowing another eat. */
const EAT_ACK_TIMEOUT_MS = 3000;

export default function PartyQuestTab({ game, session, use3D, onWebGLFail, onBattle }: { onBattle?: (active: boolean) => void; game: GameApi; session: Session; use3D: boolean; onWebGLFail: () => void }) {
  const [mode, setMode] = useState<'solo' | 'live'>('solo');
  const [alan, setAlan] = useState(true);
  const [lyra, setLyra] = useState(true);
  const [state, setState] = useState<PQState | null>(null);
  const stateRef = useRef<PQState | null>(null);
  const [meId, setMeId] = useState('me');
  const meIdRef = useRef('me');
  const [progress, setProgress] = useState(0);
  const [fx, setFx] = useState<FxEvent[]>([]);
  const [result, setResult] = useState<{ result: 'victory' | 'defeat'; loot: PQLoot } | null>(null);
  const lastTick = useRef(0);
  const playerRef = useRef(game.player);
  playerRef.current = game.player;
  const gameRef = useRef(game);
  gameRef.current = game;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const lastEatRef = useRef(0);
  /** Live mode: item id awaiting the server's `ate` ack, and when it was sent. */
  const eatPendingRef = useRef<{ id: string; at: number } | null>(null);

  // live
  const wsRef = useRef<WebSocket | null>(null);
  const [wsStatus, setWsStatus] = useState<'off' | 'connecting' | 'open' | 'closed'>('off');
  const [room, setRoom] = useState<RoomView | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [liveError, setLiveError] = useState('');

  const setPQ = (s: PQState | null) => {
    stateRef.current = s;
    setState(s);
  };

  /** Turn engine events into fx + XP for the local player. */
  const handleEvents = useCallback((events: PQEvent[]) => {
    const me = meIdRef.current;
    const key = (id: string) => (id === me ? PLAYER_KEY : id === BOSS ? 'boss' : id);
    const out: FxEvent[] = [];
    let dealt = 0;
    for (const ev of events) {
      if (ev.kind === 'hit') {
        out.push(makeFx('swing', key(ev.source)));
        out.push(makeFx(ev.amount > 0 ? 'hit' : 'miss', key(ev.target), String(ev.amount)));
        if (ev.amount > 0) out.push(makeFx('hurt', key(ev.target)));
        if (ev.source === me) dealt += ev.amount;
      } else if (ev.kind === 'heal') {
        if (ev.amount > 0) out.push(makeFx('heal', key(ev.target), String(ev.amount)));
      } else if (ev.kind === 'down') {
        out.push(makeFx('death', key(ev.target)));
      } else if (ev.kind === 'stage') {
        out.push(makeFx('text', PLAYER_KEY, `Stage ${ev.stage + 1}!`));
        for (const m of stateRef.current?.members ?? []) out.push(makeFx('revive', key(m.id)));
        out.push(makeFx('revive', 'boss'));
      } else if (ev.kind === 'special') {
        out.push(makeFx('text', 'boss', ev.text));
      } else if (ev.kind === 'victory') {
        out.push(makeFx('death', 'boss'));
      }
    }
    if (dealt > 0) {
      const g = gameRef.current;
      const levelUps: [SkillId, number][] = [];
      let gains: [SkillId, number][] = [];
      // Functional update: always builds on the latest player, so a same-tick eat or
      // victory chest can never overwrite (or be overwritten by) this XP.
      g.setPlayer((prev) => {
        const style: SkillId = STYLE_INFO[prev.combatStyle].skill;
        gains = [[style, dealt * XP_PER_DAMAGE], ['hitpoints', Math.round(dealt * HP_XP_PER_DAMAGE * 10) / 10]];
        let p = prev;
        for (const [skill, amt] of gains) {
          const r = grantXp(p, skill, amt);
          p = r.player;
          if (r.levelUp) levelUps.push([skill, r.levelUp]);
        }
        return p;
      });
      for (const [skill, lvl] of levelUps) g.celebrate(skill, lvl);
      for (const [skill, amt] of gains) out.push(makeFx('xp', PLAYER_KEY, `+${amt} ${SKILL_SHORT[skill]}`));
    }
    if (out.length) setFx((f) => [...f, ...out].slice(-60));
  }, []);

  const eatInPQ = useCallback(
    (slot: number, auto = false) => {
      const g = gameRef.current;
      const s = stateRef.current;
      const p = playerRef.current;
      const item = p.inventory[slot];
      if (!s || !item) return;
      if (s.phase !== 'fighting' && s.phase !== 'intermission') return;
      const def = getItem(item.id);
      if (def.kind !== 'food' || !def.heal) return;
      const me = s.members.find((m) => m.id === meIdRef.current);
      if (!me || !me.alive) return;
      if (me.hp >= me.maxHp && !auto) return g.toast('You are already at full health.');
      const now = Date.now();
      if (now - lastEatRef.current < PQ_EAT_COOLDOWN_MS) return;
      if (modeRef.current === 'live') {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          if (!auto) g.toast('Not connected to the party server.', 'bad');
          return;
        }
        const pending = eatPendingRef.current;
        if (pending && now - pending.at < EAT_ACK_TIMEOUT_MS) return;
        // Food is only removed from the bag once the server acknowledges with `ate`.
        eatPendingRef.current = { id: item.id, at: now };
        lastEatRef.current = now;
        ws.send(JSON.stringify({ t: 'eat', itemId: item.id }));
      } else {
        lastEatRef.current = now;
        g.setPlayer((prev) => consumeFood(prev, slot, item.id));
        const r = applyPQAction(s, { type: 'eat', memberId: me.id, amount: def.heal });
        setPQ(r.state);
        handleEvents(r.events);
      }
    },
    [handleEvents],
  );

  const maybeAutoEat = useCallback(
    (s: PQState) => {
      const p = playerRef.current;
      // Only while actively fighting — never in the lobby, intermission, or after victory/defeat.
      if (!pqShouldAutoEat(s, meIdRef.current, p.autoEat)) return;
      const slot = firstFoodSlot(p);
      if (slot >= 0) eatInPQ(slot, true);
    },
    [eatInPQ],
  );

  const finish = useCallback((res: 'victory' | 'defeat', loot: PQLoot) => {
    const g = gameRef.current;
    if (res === 'victory') {
      g.setPlayer((prev) => grantPQLoot(prev, loot));
      g.message('You conquered the Goblin King\u2019s Vault!', '#d4a843');
    } else g.message('Your party was defeated in the Vault.', '#e07060');
    setResult({ result: res, loot });
  }, []);

  // ---------------------------------------------------------------- solo loop
  useEffect(() => {
    if (mode !== 'solo' || !state || state.phase === 'victory' || state.phase === 'defeat') return;
    const iv = setInterval(() => {
      const now = performance.now();
      const el = now - lastTick.current;
      setProgress(Math.min(1, el / TICK_MS));
      if (el < TICK_MS) return;
      lastTick.current = now;
      const cur = stateRef.current;
      if (!cur) return;
      const r = pqTick(cur, Math.random);
      setPQ(r.state);
      handleEvents(r.events);
      if (r.state.phase === 'victory') finish('victory', rollPQLoot(Math.random));
      else if (r.state.phase === 'defeat') finish('defeat', { gp: 0, items: [] });
      else maybeAutoEat(r.state);
    }, 100);
    return () => clearInterval(iv);
  }, [mode, state?.phase, handleEvents, finish, maybeAutoEat]); // eslint-disable-line react-hooks/exhaustive-deps

  const startSolo = () => {
    meIdRef.current = 'me';
    setMeId('me');
    const me = memberFromPlayer(game.player, 'me');
    const party = [me];
    if (alan) party.push(aiCompanion('alan', me));
    if (lyra) party.push(aiCompanion('lyra', me));
    setResult(null);
    setFx([]);
    setPQ(createPQ(party));
    lastTick.current = performance.now();
    game.stopActivity();
    game.message('You enter the Goblin King\u2019s Vault\u2026', '#d4a843');
  };

  // ---------------------------------------------------------------- live
  const connect = useCallback(() => {
    if (session.mode !== 'server') return;
    wsRef.current?.close();
    setWsStatus('connecting');
    setLiveError('');
    const ws = new WebSocket(wsUrl(session.serverUrl, session.token));
    wsRef.current = ws;
    eatPendingRef.current = null;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      setWsStatus('open');
    };
    ws.onclose = (e) => {
      if (wsRef.current !== ws) return;
      setWsStatus('closed');
      setRoom(null);
      eatPendingRef.current = null;
      // The server rejects bad tokens with HTTP 401 before upgrading, which browsers report as a failed handshake.
      if (e.code === 4001 || !opened) setLiveError('Could not join the party server \u2014 if this keeps happening, log in again.');
    };
    ws.onerror = () => setLiveError('Connection error.');
    ws.onmessage = (msg) => {
      let data: { t: string; [k: string]: unknown };
      try {
        data = JSON.parse(String(msg.data));
      } catch {
        return;
      }
      switch (data.t) {
        case 'hello':
          meIdRef.current = (data.you as { id: string }).id;
          setMeId(meIdRef.current);
          break;
        case 'room':
          setRoom(data.room as RoomView | null);
          if (!data.room) setPQ(null);
          break;
        case 'state': {
          const s = data.state as PQState;
          const firstState = !stateRef.current || stateRef.current.phase === 'victory' || stateRef.current.phase === 'defeat';
          if (firstState && s.tick <= 1) {
            setResult(null);
            setFx([]);
          }
          setPQ(s);
          handleEvents((data.events as PQEvent[]) ?? []);
          lastTick.current = performance.now();
          maybeAutoEat(s);
          break;
        }
        case 'ate': {
          const itemId = String(data.itemId ?? '');
          if (eatPendingRef.current?.id === itemId) eatPendingRef.current = null;
          if (data.ok === true) {
            gameRef.current.setPlayer((prev) => consumeFood(prev, -1, itemId));
          } else if (data.reason) {
            gameRef.current.toast(String(data.reason), 'bad');
          }
          break;
        }
        case 'ended':
          eatPendingRef.current = null;
          finish(data.result as 'victory' | 'defeat', data.loot as PQLoot);
          break;
        case 'error':
          setLiveError(String(data.message));
          setTimeout(() => setLiveError(''), 4000);
          break;
      }
    };
  }, [session, handleEvents, finish, maybeAutoEat]);

  useEffect(() => {
    if (mode === 'live' && session.mode === 'server' && wsStatus === 'off') connect();
  }, [mode, session, wsStatus, connect]);

  useEffect(() => {
    if (mode !== 'live' || wsStatus !== 'open') return;
    const iv = setInterval(() => {
      setProgress(Math.min(1, (performance.now() - lastTick.current) / TICK_MS));
      if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ t: 'ping' }));
    }, 250);
    return () => clearInterval(iv);
  }, [mode, wsStatus]);

  useEffect(() => () => wsRef.current?.close(), []);

  const send = (o: object) => wsRef.current?.readyState === WebSocket.OPEN && wsRef.current.send(JSON.stringify(o));

  // ---------------------------------------------------------------- view
  const gear = useMemo(() => gearTints(game.player), [game.player.equipment]); // eslint-disable-line react-hooks/exhaustive-deps
  const entities = useMemo<ViewEntity[]>(() => {
    if (!state) return [];
    const boss = getMonster(state.bossId);
    const list: ViewEntity[] = [
      { key: 'boss', kind: 'monster', monsterId: state.bossId, name: boss.name, hp: state.bossHp, maxHp: state.bossMaxHp, level: boss.level, dead: state.bossHp <= 0 },
    ];
    for (const m of state.members) {
      if (m.id === meId) continue;
      list.push({ key: m.id, kind: 'ally', name: m.name, hp: m.hp, maxHp: m.maxHp, role: m.role, tier: m.tier as TierId | undefined, dead: !m.alive });
    }
    return list;
  }, [state, meId]);
  const me = state?.members.find((m) => m.id === meId);
  const running = !!state && state.phase !== 'victory' && state.phase !== 'defeat';
  useEffect(() => {
    onBattle?.(running);
    return () => onBattle?.(false);
  }, [running, onBattle]);
  const foods = game.player.inventory
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s && getItem(s.id).kind === 'food')
    .reduce<{ id: string; slot: number; count: number }[]>((acc, { s, i }) => {
      const e = acc.find((a) => a.id === s!.id);
      if (e) e.count++;
      else acc.push({ id: s!.id, slot: i, count: 1 });
      return acc;
    }, []);

  const runView = state && (
    <>
      <div className="panel p-2 flex items-center justify-between">
        <div>
          <div className="title-gold font-bold text-sm">
            Stage {state.stage + 1}/3 · {PQ_STAGES[state.stage].title}
          </div>
          <div className="text-[11px] text-parch-dim font-mono">
            {state.phase === 'intermission' ? 'Catch your breath\u2026' : state.phase === 'victory' ? 'Victory!' : state.phase === 'defeat' ? 'Defeated' : `Tick ${state.tick}`}
          </div>
        </div>
        <div className="w-1/2">
          <Bar value={state.bossHp} max={state.bossMaxHp} height={14} label={`${getMonster(state.bossId).name} ${state.bossHp}/${state.bossMaxHp}`} />
        </div>
      </div>
      <div className="panel overflow-hidden p-0 h-[42vh] min-h-[260px] max-h-[480px]">
        <Viewport
          use3D={use3D}
          onWebGLFail={onWebGLFail}
          zone="vault"
          entities={entities}
          player={{ name: game.player.name, hp: me?.hp ?? 0, maxHp: me?.maxHp ?? 10, gear }}
          targetKey={running ? 'boss' : null}
          onTarget={() => undefined}
          fx={fx}
          progress={running ? progress : undefined}
        />
      </div>
      <Panel title="Party">
        <div className="flex flex-col gap-1">
          {state.members.map((m) => (
            <div key={m.id} className={`flex items-center gap-2 ${m.alive ? '' : 'opacity-50'}`}>
              <span className="w-24 text-xs truncate">
                {m.id === meId ? <span className="text-gold">{m.name} (you)</span> : m.name}
                <span className="block text-[9px] text-parch-dim uppercase">{m.isAI ? `AI ${m.role}` : m.role}</span>
              </span>
              <div className="flex-1">
                <Bar value={m.hp} max={m.maxHp} height={12} label={m.alive ? `${m.hp}/${m.maxHp}` : 'DOWN'} />
              </div>
            </div>
          ))}
        </div>
        <div className="flex gap-1.5 flex-wrap mt-2">
          {foods.length === 0 && <span className="text-xs text-parch-dim">No food — bring some next time!</span>}
          {foods.map((f) => (
            <button key={f.id} className="btn flex items-center gap-1 px-2" disabled={!running || !me?.alive} onClick={() => eatInPQ(f.slot)}>
              <ItemIcon id={f.id} size={24} />
              <span className="text-xs">
                <span className="text-heal">+{getItem(f.id).heal}</span> ×{f.count}
              </span>
            </button>
          ))}
        </div>
        <div className="flex gap-1.5 mt-2 items-center">
          <Toggle on={game.player.autoEat} onChange={(v) => game.setPlayer((p) => ({ ...p, autoEat: v }))} label="Auto-Eat" />
          {mode === 'solo' && (
            <button className="btn btn-red ml-auto" onClick={() => (setPQ(null), setResult(null))}>
              {running ? 'Abandon' : 'Leave Vault'}
            </button>
          )}
          {mode === 'live' && (
            <button className="btn btn-red ml-auto" onClick={() => (send({ t: 'leave' }), setPQ(null))}>
              Leave Party
            </button>
          )}
        </div>
      </Panel>
      <div className="panel p-2 h-28 overflow-y-auto scroll-thin flex flex-col-reverse font-mono text-[12px] leading-snug">
        <div>
          {state.log.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      </div>
    </>
  );

  return (
    <div className="flex flex-col gap-2">
      <Panel title="The Goblin King’s Vault" right={<span className="text-[10px] text-parch-dim">3-stage Party Quest</span>}>
        <p className="text-sm text-parch-dim mb-2">Gatekeepers → The War Shaman → King Grimgor. Bring food. Victory chest loot for everyone!</p>
        <div className="grid grid-cols-2 gap-1.5">
          <button className={`btn text-sm ${mode === 'solo' ? 'btn-active' : ''}`} onClick={() => setMode('solo')} disabled={running && mode === 'live'}>
            Solo + AI
          </button>
          <button className={`btn text-sm ${mode === 'live' ? 'btn-active' : ''}`} onClick={() => setMode('live')} disabled={running && mode === 'solo'}>
            Live Co-op
          </button>
        </div>
      </Panel>

      {mode === 'solo' && !state && (
        <Panel title="Assemble your party">
          <div className="flex flex-col gap-1.5">
            <Toggle on={alan} onChange={setAlan} label={<span>Sir Alan <span className="text-parch-dim text-xs">— Tank, draws aggro</span></span>} />
            <Toggle on={lyra} onChange={setLyra} label={<span>Lyra <span className="text-parch-dim text-xs">— Healer, mends wounds</span></span>} />
          </div>
          <button className="btn btn-gold w-full mt-3 text-base" onClick={startSolo}>
            Enter the Vault
          </button>
          {!alan && !lyra && <p className="text-xs text-crimson mt-1">Solo is hard mode. Bring lots of food!</p>}
        </Panel>
      )}

      {mode === 'live' && session.mode !== 'server' && (
        <Panel>
          <p className="text-sm">Live co-op needs the multiplayer server. Open <b>Settings</b>, set the server URL, then log in with your username & PIN.</p>
        </Panel>
      )}

      {mode === 'live' && session.mode === 'server' && (!state || !running) && !result && (
        <Panel
          title="Co-op Lobby"
          right={<span className={`text-xs font-mono ${wsStatus === 'open' ? 'text-heal' : 'text-crimson'}`}>{wsStatus}</span>}
        >
          {liveError && <p className="text-sm text-crimson mb-2">{liveError}</p>}
          {wsStatus !== 'open' && (
            <button className="btn w-full" onClick={connect}>
              {wsStatus === 'connecting' ? 'Connecting…' : 'Reconnect'}
            </button>
          )}
          {wsStatus === 'open' && !room && (
            <div className="flex flex-col gap-2">
              <button className="btn btn-gold w-full" onClick={() => send({ t: 'create' })}>
                Create Room
              </button>
              <div className="flex gap-1.5">
                <input
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={4}
                  className="flex-1 min-h-[44px] px-3 rounded bg-black/40 border border-edge text-parch text-lg font-mono tracking-[0.4em] text-center"
                  placeholder="0000"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                />
                <button className="btn" disabled={joinCode.length !== 4} onClick={() => send({ t: 'join', code: joinCode })}>
                  Join
                </button>
              </div>
            </div>
          )}
          {wsStatus === 'open' && room && (
            <div>
              <div className="text-center mb-2">
                <div className="text-xs text-parch-dim">Room Code</div>
                <div className="title-gold text-4xl font-mono tracking-[0.3em]">{room.code}</div>
                <div className="text-[11px] text-parch-dim">Share this with Alan & friends</div>
              </div>
              <div className="flex flex-col gap-1 mb-2">
                {room.members.map((m) => (
                  <div key={m.id} className="flex items-center gap-2 p-1.5 rounded bg-black/25 border border-edge/50">
                    <span className="flex-1 text-sm">
                      {m.name} {m.isHost && <span className="text-gold text-xs">(host)</span>} {m.id === meId && <span className="text-parch-dim text-xs">you</span>}
                    </span>
                    <span className="text-xs font-mono text-parch-dim">Cmb {m.combat}</span>
                    <span className={`text-xs font-bold ${m.ready || m.isHost ? 'text-heal' : 'text-crimson'}`}>{m.isHost ? 'HOST' : m.ready ? 'READY' : 'NOT READY'}</span>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5">
                {room.hostId === meId ? (
                  <button className="btn btn-gold flex-1" onClick={() => send({ t: 'start' })} disabled={room.members.some((m) => !m.isHost && !m.ready)}>
                    Start Quest
                  </button>
                ) : (
                  <button
                    className={`btn flex-1 ${room.members.find((m) => m.id === meId)?.ready ? 'btn-green' : ''}`}
                    onClick={() => send({ t: 'ready', ready: !room.members.find((m) => m.id === meId)?.ready })}
                  >
                    {room.members.find((m) => m.id === meId)?.ready ? 'Ready ✓' : 'Ready Up'}
                  </button>
                )}
                <button className="btn btn-red" onClick={() => send({ t: 'leave' })}>
                  Leave
                </button>
              </div>
            </div>
          )}
        </Panel>
      )}

      {state && runView}

      {result && (
        <Modal title={result.result === 'victory' ? 'Victory Chest!' : 'Defeated'} onClose={() => (setResult(null), mode === 'solo' && setPQ(null))}>
          {result.result === 'victory' ? (
            <div>
              <p className="text-sm mb-2">King Grimgor has fallen! You open the vault chest and find:</p>
              <div className="flex items-center gap-2 mb-2 text-gold font-mono">
                <CoinsIcon /> {result.loot.gp} gp
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {result.loot.items.map((it) => (
                  <div key={it.id} className="slot flex flex-col items-center justify-center aspect-auto! p-1">
                    <ItemIcon id={it.id} size={32} />
                    <span className="text-[9px] text-center leading-tight">
                      {it.qty > 1 ? `${it.qty}× ` : ''}
                      {getItem(it.id).name}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-parch-dim mt-2">Items that didn’t fit in your bag were sent to your bank.</p>
            </div>
          ) : (
            <p className="text-sm">Your party was overwhelmed. Train up, bring more food, and try again!</p>
          )}
          <button className="btn btn-gold w-full mt-3" onClick={() => (setResult(null), mode === 'solo' && setPQ(null))}>
            Continue
          </button>
        </Modal>
      )}
    </div>
  );
}
