import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { createPQ, pqTick, applyPQAction, rollPQLoot, PQ_MAX_PARTY, PQ_EAT_COOLDOWN_MS } from '../src/engine/pq.ts';
import { gearBonuses, level, maxHp, newPlayer } from '../src/engine/player.ts';
import { getItem, isItem } from '../src/engine/items.ts';
import { combatLevel } from '../src/engine/xp.ts';
import { verifyToken } from './auth.js';

export const WS_PATH = '/ws/pq';
export const ALLOWED_TIERS = ['bronze', 'iron', 'steel', 'mithril', 'adamant', 'rune'];

/**
 * Build a PQMemberInit from the player's server-side save. Client-sent stats are never trusted.
 * @param {import('../src/engine/player.ts').Player} p
 * @returns {import('../src/engine/pq.ts').PQMemberInit}
 */
export function memberFromPlayer(p, id, name) {
  const weapon = p.equipment.weapon && isItem(p.equipment.weapon) ? getItem(p.equipment.weapon) : undefined;
  return {
    id,
    name,
    role: 'fighter',
    isAI: false,
    maxHp: maxHp(p),
    attack: level(p, 'attack'),
    strength: level(p, 'strength'),
    defence: level(p, 'defence'),
    bonuses: gearBonuses(p),
    tier: weapon?.tier && ALLOWED_TIERS.includes(weapon.tier) ? weapon.tier : undefined,
  };
}

/** True if `id` is a real, edible food item. */
export function isFood(id) {
  if (typeof id !== 'string' || !isItem(id)) return false;
  const def = getItem(id);
  return def.kind === 'food' && typeof def.heal === 'number' && def.heal > 0;
}

/**
 * Food a player brings into the vault: counted from the bag in their server-side save.
 * @param {import('../src/engine/player.ts').Player} p
 * @returns {Map<string, number>}
 */
export function foodFromPlayer(p) {
  const food = new Map();
  for (const s of p.inventory) if (s && isFood(s.id)) food.set(s.id, (food.get(s.id) ?? 0) + s.qty);
  return food;
}

const memberCombat = (m) => combatLevel(m.attack, m.strength, m.defence, m.maxHp);

/**
 * Party Quest websocket hub. Server-authoritative tick loop per room.
 * @param {{ httpServer: import('node:http').Server, secret: string, tickMs: number, rng?: () => number, logger?: Pick<Console,'log'|'warn'|'error'>,
 *   loadPlayer?: (usernameKey: string) => import('../src/engine/player.ts').Player | null, eatCooldownMs?: number }} opts
 */
export function createPQHub({ httpServer, secret, tickMs, rng = Math.random, logger = console, loadPlayer = () => null, eatCooldownMs = PQ_EAT_COOLDOWN_MS }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  /** @type {Map<string, Room>} */
  const rooms = new Map();
  /** usernameKey -> room code (one room per user) */
  const userRoom = new Map();

  /**
   * @typedef {{ id: string, usernameKey: string, display: string, ws: import('ws').WebSocket, roomCode: string|null, ready: boolean, member: any, alive: boolean,
   *   food: Map<string, number>, lastEat: number }} Client
   * @typedef {{ code: string, hostId: string, phase: 'lobby'|'running'|'ended', members: Map<string, Client>, state: any, interval: any, departed: Set<string> }} Room
   */

  const send = (ws, msg) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(msg));
  };
  const error = (c, message) => send(c.ws, { t: 'error', message });
  const broadcast = (room, msg) => {
    const data = JSON.stringify(msg);
    for (const c of room.members.values()) if (c.ws.readyState === 1) c.ws.send(data);
  };

  const roomView = (room) => ({
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    members: [...room.members.values()].map((c) => ({
      id: c.id,
      name: c.display,
      ready: c.ready,
      isHost: c.id === room.hostId,
      combat: memberCombat(c.member),
    })),
  });
  const broadcastRoom = (room) => broadcast(room, { t: 'room', room: roomView(room) });

  /** (Re)load a client's combat stats and food from their server-side save (starter character if none). */
  function loadMember(c) {
    let p = null;
    try {
      p = loadPlayer(c.usernameKey);
    } catch (err) {
      logger.warn('[pq] failed to load save for', c.usernameKey, err);
    }
    if (!p) p = newPlayer(c.display);
    c.member = memberFromPlayer(p, c.id, c.display);
    c.food = foodFromPlayer(p);
  }

  function newCode() {
    if (rooms.size >= 9000) return null;
    for (;;) {
      const code = String(crypto.randomInt(1000, 10000));
      if (!rooms.has(code)) return code;
    }
  }

  /** Departed members must stay dead even through intermission revives. */
  function killDeparted(room, state) {
    if (!room.departed.size) return state;
    let changed = false;
    const members = state.members.map((m) => {
      if (room.departed.has(m.id) && (m.alive || m.hp > 0)) {
        changed = true;
        return { ...m, hp: 0, alive: false };
      }
      return m;
    });
    return changed ? { ...state, members } : state;
  }

  function stopLoop(room) {
    if (room.interval) clearInterval(room.interval);
    room.interval = null;
  }

  function endRun(room) {
    stopLoop(room);
    const result = room.state.phase === 'victory' ? 'victory' : 'defeat';
    for (const c of room.members.values()) {
      const loot = result === 'victory' ? rollPQLoot(rng) : { gp: 0, items: [] };
      send(c.ws, { t: 'ended', result, loot });
    }
    room.phase = 'ended';
    broadcastRoom(room);
    room.phase = 'lobby';
    room.state = null;
    room.departed.clear();
    for (const c of room.members.values()) c.ready = false;
    broadcastRoom(room);
  }

  function tick(room) {
    if (room.phase !== 'running' || !room.state) return;
    try {
      const { state, events } = pqTick(room.state, rng);
      room.state = killDeparted(room, state);
      broadcast(room, { t: 'state', state: room.state, events });
      if (room.state.phase === 'victory' || room.state.phase === 'defeat') endRun(room);
    } catch (err) {
      logger.error('[pq] tick failed', err);
      stopLoop(room);
    }
  }

  function leaveRoom(c) {
    const code = c.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    c.roomCode = null;
    c.ready = false;
    if (userRoom.get(c.usernameKey) === code) userRoom.delete(c.usernameKey);
    if (!room) return;
    room.members.delete(c.id);
    if (room.members.size === 0) {
      stopLoop(room);
      rooms.delete(code);
      return;
    }
    if (room.hostId === c.id) room.hostId = room.members.keys().next().value;
    if (room.phase === 'running' && room.state) {
      room.departed.add(c.id);
      const wasAlive = room.state.members.some((m) => m.id === c.id && m.alive);
      room.state = killDeparted(room, room.state);
      broadcast(room, { t: 'state', state: room.state, events: wasAlive ? [{ kind: 'down', target: c.id }] : [] });
    }
    broadcastRoom(room);
  }

  function joinRoom(c, room) {
    c.roomCode = room.code;
    c.ready = false;
    room.members.set(c.id, c);
    userRoom.set(c.usernameKey, room.code);
  }

  function inAnyRoom(c) {
    return !!c.roomCode || userRoom.has(c.usernameKey);
  }

  /** @param {Client} c */
  function handle(c, msg) {
    const room = c.roomCode ? rooms.get(c.roomCode) : undefined;
    switch (msg.t) {
      case 'ping':
        return send(c.ws, { t: 'pong' });
      case 'create': {
        if (inAnyRoom(c)) return error(c, 'You are already in a party');
        const code = newCode();
        if (!code) return error(c, 'Server is full, try again later');
        loadMember(c);
        const r = { code, hostId: c.id, phase: 'lobby', members: new Map(), state: null, interval: null, departed: new Set() };
        rooms.set(code, r);
        joinRoom(c, r);
        return broadcastRoom(r);
      }
      case 'join': {
        if (inAnyRoom(c)) return error(c, 'You are already in a party');
        const code = typeof msg.code === 'string' || typeof msg.code === 'number' ? String(msg.code).trim() : '';
        const r = rooms.get(code);
        if (!r) return error(c, 'No party with that code');
        if (r.phase !== 'lobby') return error(c, 'That party has already started');
        if (r.members.size >= PQ_MAX_PARTY) return error(c, 'That party is full');
        loadMember(c);
        joinRoom(c, r);
        return broadcastRoom(r);
      }
      case 'ready': {
        if (!room) return error(c, 'You are not in a party');
        if (room.phase !== 'lobby') return error(c, 'The party has already started');
        c.ready = !!msg.ready;
        return broadcastRoom(room);
      }
      case 'start': {
        if (!room) return error(c, 'You are not in a party');
        if (room.hostId !== c.id) return error(c, 'Only the host can start');
        if (room.phase !== 'lobby') return error(c, 'The party has already started');
        const list = [...room.members.values()];
        if (list.length < 1 || list.length > PQ_MAX_PARTY) return error(c, 'Party must have 1-4 members');
        if (list.some((m) => m.id !== room.hostId && !m.ready)) return error(c, 'Not everyone is ready');
        // Re-read every save so stats/food reflect the latest synced progress.
        for (const m of list) {
          loadMember(m);
          m.lastEat = 0;
        }
        room.state = createPQ(list.map((m) => m.member));
        room.departed.clear();
        room.phase = 'running';
        broadcastRoom(room);
        broadcast(room, { t: 'state', state: room.state, events: [] });
        room.interval = setInterval(() => tick(room), tickMs);
        return;
      }
      case 'eat': {
        const itemId = typeof msg.itemId === 'string' ? msg.itemId : '';
        const reject = (reason) => send(c.ws, { t: 'ate', ok: false, itemId, reason });
        if (!room || room.phase !== 'running' || !room.state) return reject('No quest in progress');
        if (!isFood(itemId)) return reject('You can\u2019t eat that');
        const me = room.state.members.find((m) => m.id === c.id);
        if (!me || !me.alive || room.state.phase === 'victory' || room.state.phase === 'defeat') return reject('You can\u2019t eat right now');
        const now = Date.now();
        if (now - c.lastEat < eatCooldownMs) return reject('You are already eating');
        const have = c.food.get(itemId) ?? 0;
        if (have <= 0) return reject('You have none of that food');
        c.lastEat = now;
        c.food.set(itemId, have - 1);
        const { state, events } = applyPQAction(room.state, { type: 'eat', memberId: c.id, amount: getItem(itemId).heal });
        room.state = state;
        send(c.ws, { t: 'ate', ok: true, itemId, heal: events[0]?.amount ?? 0, left: have - 1 });
        return broadcast(room, { t: 'state', state, events });
      }
      case 'leave':
        if (!room) return;
        leaveRoom(c);
        return send(c.ws, { t: 'room', room: null });
      default:
        return error(c, 'Unknown message');
    }
  }

  wss.on('connection', (ws, req, user) => {
    /** @type {Client} */
    const c = {
      id: 'p_' + crypto.randomBytes(6).toString('hex'),
      usernameKey: user.u,
      display: user.d,
      ws,
      roomCode: null,
      ready: false,
      member: null,
      alive: true,
      food: new Map(),
      lastEat: 0,
    };
    ws.on('pong', () => (c.alive = true));
    ws.on('message', (data, isBinary) => {
      let msg;
      try {
        msg = JSON.parse(isBinary ? Buffer.from(data).toString('utf8') : data.toString());
      } catch {
        return error(c, 'Invalid JSON');
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return error(c, 'Invalid message');
      try {
        handle(c, msg);
      } catch (err) {
        logger.error('[pq] handler failed', err);
        error(c, 'Server error');
      }
    });
    ws.on('close', () => leaveRoom(c));
    clients.add(c);
    ws.once('close', () => clients.delete(c));
    send(ws, { t: 'hello', you: { id: c.id, username: c.display } });
  });

  /** @type {Set<any>} */
  const clients = new Set();
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {}
    }
  }, 30000);
  heartbeat.unref?.();

  const onUpgrade = (req, socket, head) => {
    socket.on('error', () => {});
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== WS_PATH) {
      socket.destroy();
      return;
    }
    // Authenticate BEFORE upgrading: unauthorized clients never get a websocket.
    const user = verifyToken(secret, url.searchParams.get('token') ?? '');
    if (!user) {
      if (!socket.writable) return void socket.destroy();
      // Destroy once the 401 has been flushed (same pattern as ws's abortHandshake).
      socket.once('finish', () => socket.destroy());
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Attach immediately so a socket error can never become an uncaught exception.
      ws.on('error', (err) => logger.warn?.('[pq] socket error', err?.message ?? err));
      wss.emit('connection', ws, req, user);
    });
  };
  httpServer.on('upgrade', onUpgrade);

  async function close() {
    clearInterval(heartbeat);
    httpServer.off('upgrade', onUpgrade);
    for (const room of rooms.values()) stopLoop(room);
    rooms.clear();
    userRoom.clear();
    for (const ws of wss.clients) ws.terminate();
    await new Promise((resolve) => wss.close(() => resolve(undefined)));
  }

  return { wss, rooms, close };
}
