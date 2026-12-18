import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import WebSocket from 'ws';
import { createServer } from '../server/app.js';
import { createRateLimiter, hashPin, verifyPin } from '../server/auth.js';
import { mulberry32 } from '../src/engine/rng.ts';
import { newPlayer } from '../src/engine/player.ts';
import { addItem, emptyInventory } from '../src/engine/inventory.ts';
import { xpForLevel } from '../src/engine/xp.ts';

const QUIET = { log() {}, warn() {}, error() {} };
const LOOSE_LIMITS = {
  loginUser: { max: 10, windowMs: 600000 },
  loginIp: { max: 10000, windowMs: 600000 },
  registerUser: { max: 1000, windowMs: 600000 },
  registerIp: { max: 10000, windowMs: 600000 },
};

/** A maxed-out save (level 99 melee, rune gear, lobsters) — what the server derives PQ stats from. */
function strongSave(name) {
  const p = newPlayer(name);
  for (const s of ['attack', 'strength', 'defence', 'hitpoints']) p.xp[s] = xpForLevel(99);
  p.equipment = { weapon: 'rune_weapon', shield: 'rune_shield', helm: 'rune_helm', body: 'rune_body', legs: 'rune_legs' };
  p.inventory = addItem(emptyInventory(), 'lobster', 10).inv;
  p.hp = 99;
  return p;
}

const STRONG = { maxHp: 99, attack: 99, strength: 99, defence: 99, bonuses: { att: 200, str: 200, def: 200 }, tier: 'rune' };

let srv;
let base;
let wsBase;

beforeAll(async () => {
  srv = createServer({ secret: 'test-secret', tickMs: 20, rng: mulberry32(42), logger: QUIET, rateLimits: LOOSE_LIMITS });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const { port } = srv.server.address();
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}`;
});

afterAll(async () => {
  await srv.close();
});

const api = async (method, path, body, token) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json, headers: res.headers };
};

const register = async (username, pin = '1234') => {
  const r = await api('POST', '/api/auth/register', { username, pin });
  expect(r.status).toBe(201);
  return r.json.token;
};

/** WebSocket test client with a message queue and predicate waits. */
function connect(token, root = wsBase) {
  const ws = new WebSocket(`${root}/ws/pq${token !== undefined ? `?token=${encodeURIComponent(token)}` : ''}`);
  const queue = [];
  const waiters = [];
  let closeInfo = null;
  const closeWaiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    queue.push(msg);
    for (const w of [...waiters]) w.check();
  });
  ws.on('close', (code, reason) => {
    closeInfo = { code, reason: reason.toString() };
    closeWaiters.splice(0).forEach((f) => f(closeInfo));
  });
  ws.on('error', () => {});
  const client = {
    ws,
    queue,
    send: (m) => ws.send(JSON.stringify(m)),
    /** Resolve with (and consume up to) the first queued message matching pred. */
    next(pred, timeout = 5000) {
      const p = typeof pred === 'string' ? (m) => m.t === pred : pred;
      return new Promise((resolve, reject) => {
        const w = {
          check() {
            const i = queue.findIndex(p);
            if (i < 0) return false;
            const [m] = queue.splice(0, i + 1).slice(-1);
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(w), 1);
            resolve(m);
            return true;
          },
        };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          reject(new Error(`Timed out waiting for message; queue: ${JSON.stringify(queue.map((m) => m.t))}`));
        }, timeout);
        waiters.push(w);
        w.check();
      });
    },
    closed() {
      return closeInfo ? Promise.resolve(closeInfo) : new Promise((r) => closeWaiters.push(r));
    },
    close() {
      ws.close();
      return client.closed();
    },
  };
  return client;
}

const waitFor = async (fn, timeout = 2000) => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('http api', () => {
  it('health', async () => {
    const r = await api('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, name: 'oakvale-rpg' });
    expect(typeof r.json.time).toBe('number');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('CORS preflight', async () => {
    const res = await fetch(base + '/api/save', { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
  });

  it('unknown api route is 404 json', async () => {
    const r = await api('GET', '/api/nope');
    expect(r.status).toBe(404);
    expect(r.json.error).toBeTruthy();
  });

  it('register: success, duplicate (case-insensitive), invalid', async () => {
    const r = await api('POST', '/api/auth/register', { username: 'Alice_1', pin: '1234' });
    expect(r.status).toBe(201);
    expect(r.json.username).toBe('Alice_1');
    expect(typeof r.json.token).toBe('string');

    expect((await api('POST', '/api/auth/register', { username: 'alice_1', pin: '9999' })).status).toBe(409);
    expect((await api('POST', '/api/auth/register', { username: 'ab', pin: '1234' })).status).toBe(400);
    expect((await api('POST', '/api/auth/register', { username: 'bad name!', pin: '1234' })).status).toBe(400);
    expect((await api('POST', '/api/auth/register', { username: 'x'.repeat(21), pin: '1234' })).status).toBe(400);
    expect((await api('POST', '/api/auth/register', { username: 'Bobby', pin: '123' })).status).toBe(400);
    expect((await api('POST', '/api/auth/register', { username: 'Bobby', pin: 'abcd' })).status).toBe(400);
    expect((await api('POST', '/api/auth/register', {})).status).toBe(400);
    expect((await api('POST', '/api/auth/register', '{bad json')).status).toBe(400);
  });

  it('login ok / bad pin / unknown user', async () => {
    await register('LoginUser', '4321');
    const ok = await api('POST', '/api/auth/login', { username: 'loginuser', pin: '4321' });
    expect(ok.status).toBe(200);
    expect(ok.json.username).toBe('LoginUser');
    expect(typeof ok.json.token).toBe('string');
    expect((await api('POST', '/api/auth/login', { username: 'LoginUser', pin: '0000' })).status).toBe(401);
    expect((await api('POST', '/api/auth/login', { username: 'Nobody', pin: '0000' })).status).toBe(401);
  });

  it('login throttle returns 429 after repeated failures', async () => {
    await register('Throttled', '1111');
    for (let i = 0; i < 10; i++) expect((await api('POST', '/api/auth/login', { username: 'Throttled', pin: '0000' })).status).toBe(401);
    expect((await api('POST', '/api/auth/login', { username: 'Throttled', pin: '1111' })).status).toBe(429);
  });

  it('save round trip', async () => {
    const token = await register('Saver');
    const empty = await api('GET', '/api/save', undefined, token);
    expect(empty.status).toBe(200);
    expect(empty.json.save).toBeNull();

    const p = newPlayer('SomeoneElse');
    p.xp.attack = 5000;
    p.gp = 777;
    const put = await api('PUT', '/api/save', { save: p }, token);
    expect(put.status).toBe(200);
    expect(put.json.ok).toBe(true);
    expect(typeof put.json.updatedAt).toBe('number');

    const got = await api('GET', '/api/save', undefined, token);
    expect(got.json.save.name).toBe('Saver');
    expect(got.json.save.gp).toBe(777);
    expect(got.json.save.xp.attack).toBe(5000);
    expect(got.json.updatedAt).toBe(put.json.updatedAt);
  });

  it('rejects a stale / legacy save over a newer stored save with 409 (regression)', async () => {
    const token = await register('Upgrader');
    // First write may be a legacy save: nothing stored yet, migrated on the way in.
    const legacy = { ...newPlayer('Upgrader'), version: 2, gp: 111 };
    delete legacy.mana;
    delete legacy.quests;
    expect((await api('PUT', '/api/save', { save: legacy }, token)).status).toBe(200);

    const v3 = newPlayer('Upgrader');
    v3.gp = 999;
    expect((await api('PUT', '/api/save', { save: v3 }, token)).status).toBe(200);

    const stale = { ...v3, version: 2, gp: 1 };
    const outdated = await api('PUT', '/api/save', { save: stale }, token);
    expect(outdated.status).toBe(409);
    expect(outdated.json.error).toBe('Save version outdated — please refresh the app.');
    const { version: _drop, ...unversioned } = { ...v3, gp: 2 };
    expect((await api('PUT', '/api/save', { save: unversioned }, token)).status).toBe(409);

    const got = await api('GET', '/api/save', undefined, token);
    expect(got.json.save.gp).toBe(999);
    expect(got.json.save.version).toBe(4);
    // Same-version saves still go through.
    expect((await api('PUT', '/api/save', { save: { ...v3, gp: 1000 } }, token)).status).toBe(200);
  });

  it('save auth + validation', async () => {
    const token = await register('Saver2');
    expect((await api('PUT', '/api/save', { save: newPlayer('x') })).status).toBe(401);
    expect((await api('GET', '/api/save')).status).toBe(401);
    expect((await api('GET', '/api/save', undefined, 'garbage')).status).toBe(401);
    expect((await api('PUT', '/api/save', { save: 'garbage' }, token)).status).toBe(400);
    expect((await api('PUT', '/api/save', { save: { name: 5 } }, token)).status).toBe(400);
    expect((await api('PUT', '/api/save', {}, token)).status).toBe(400);
  });

  it('tampered token rejected', async () => {
    const token = await register('Tamper');
    const [payload, sig] = token.split('.');
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    data.u = 'saver';
    data.d = 'Saver';
    const forged = Buffer.from(JSON.stringify(data)).toString('base64url') + '.' + sig;
    expect((await api('GET', '/api/save', undefined, forged)).status).toBe(401);
    const badSig = payload + '.' + Buffer.from('x'.repeat(32)).toString('base64url');
    expect((await api('GET', '/api/save', undefined, badSig)).status).toBe(401);
    expect((await api('GET', '/api/save', undefined, token)).status).toBe(200);
  });

  it('leaderboard ordered by total xp', async () => {
    const mk = async (name, xp) => {
      const t = await register(name);
      const p = newPlayer(name);
      p.xp.attack = xp;
      p.xp.strength = xp;
      expect((await api('PUT', '/api/save', { save: p }, t)).status).toBe(200);
    };
    await mk('LbLow', 100);
    await mk('LbHigh', 200000);
    await mk('LbMid', 20000);
    const r = await api('GET', '/api/leaderboard?limit=100');
    expect(r.status).toBe(200);
    const names = r.json.entries.map((e) => e.username);
    expect(names.indexOf('LbHigh')).toBeLessThan(names.indexOf('LbMid'));
    expect(names.indexOf('LbMid')).toBeLessThan(names.indexOf('LbLow'));
    const xs = r.json.entries.map((e) => e.totalXp);
    expect([...xs].sort((a, b) => b - a)).toEqual(xs);
    r.json.entries.forEach((e, i) => expect(e.rank).toBe(i + 1));
    const top = r.json.entries[names.indexOf('LbHigh')];
    expect(top.totalLevel).toBeGreaterThan(10);
    expect(top.combatLevel).toBeGreaterThan(3);
    const lim = await api('GET', '/api/leaderboard?limit=2');
    expect(lim.json.entries).toHaveLength(2);
  });
});

describe('party quest websocket', () => {
  let tokenA;
  let tokenB;
  let tokenC;
  beforeAll(async () => {
    tokenA = await register('PqHost');
    tokenB = await register('PqGuest');
    tokenC = await register('PqThird');
    for (const [t, n] of [[tokenA, 'PqHost'], [tokenB, 'PqGuest']]) {
      expect((await api('PUT', '/api/save', { save: strongSave(n) }, t)).status).toBe(200);
    }
  });

  /** Resolve with the HTTP status of a rejected handshake (or 101 if it upgraded). */
  const handshakeStatus = (url) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url);
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode);
        res.resume();
        ws.terminate();
      });
      ws.on('open', () => {
        resolve(101);
        ws.terminate();
      });
      ws.on('error', () => {});
    });

  it('rejects unauthenticated / bad-token upgrades with HTTP 401 before upgrading', async () => {
    let connections = 0;
    const onConn = () => connections++;
    srv.wss.on('connection', onConn);
    try {
      expect(await handshakeStatus(`${wsBase}/ws/pq`)).toBe(401);
      expect(await handshakeStatus(`${wsBase}/ws/pq?token=nope.nope`)).toBe(401);
      expect(connections).toBe(0);
      expect(srv.wss.clients.size).toBe(0);
    } finally {
      srv.wss.off('connection', onConn);
    }
  });

  it('401 response is raw HTTP with Connection: close and the socket is destroyed', async () => {
    const { port } = srv.server.address();
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        port,
        host: '127.0.0.1',
        path: '/ws/pq?token=bad',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' },
      });
      req.on('response', (r) => {
        r.resume();
        r.on('end', () => resolve(r));
      });
      req.on('upgrade', () => reject(new Error('should not upgrade')));
      req.on('error', reject);
      req.end();
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers.connection).toBe('close');
  });

  it('upgraded sockets have an error handler attached immediately', async () => {
    let listeners = -1;
    const onConn = (ws) => (listeners = ws.listenerCount('error'));
    srv.wss.prependListener('connection', onConn);
    const a = connect(tokenA);
    try {
      await a.next('hello');
      expect(listeners).toBeGreaterThan(0);
    } finally {
      srv.wss.off('connection', onConn);
      await a.close();
    }
  });

  it('destroys upgrades on other paths', async () => {
    const ws = new WebSocket(`${wsBase}/ws/other?token=${tokenA}`);
    const err = await new Promise((resolve) => {
      ws.on('error', resolve);
      ws.on('open', () => resolve(null));
    });
    expect(err).toBeTruthy();
  });

  it('full flow: create, join, ready, start, state, eat, ended, cleanup', { timeout: 30000 }, async () => {
    const a = connect(tokenA);
    const b = connect(tokenB);
    const helloA = await a.next('hello');
    const helloB = await b.next('hello');
    expect(helloA.you.username).toBe('PqHost');
    expect(helloA.you.id).toMatch(/^p_/);
    expect(helloB.you.id).not.toBe(helloA.you.id);

    a.send({ t: 'ping' });
    await a.next('pong');

    a.send({ t: 'create', member: { ...STRONG, maxHp: 5000, attack: -3, tier: 'dragon', name: 'Hacker', role: 'tank', isAI: true } });
    const created = await a.next('room');
    const code = created.room.code;
    expect(code).toMatch(/^[1-9]\d{3}$/);
    expect(created.room.hostId).toBe(helloA.you.id);
    expect(created.room.phase).toBe('lobby');
    expect(created.room.members).toHaveLength(1);
    expect(created.room.members[0]).toMatchObject({ id: helloA.you.id, name: 'PqHost', isHost: true, ready: false });
    expect(srv.rooms.size).toBe(1);

    // Re-create while already in a room → error
    a.send({ t: 'create', member: STRONG });
    expect((await a.next('error')).message).toMatch(/already/i);

    // Bad code
    b.send({ t: 'join', code: '0000', member: STRONG });
    expect((await b.next('error')).message).toBeTruthy();

    b.send({ t: 'join', code, member: STRONG });
    const joined = await b.next((m) => m.t === 'room' && m.room.members.length === 2);
    expect(joined.room.members[1]).toMatchObject({ id: helloB.you.id, name: 'PqGuest', isHost: false, ready: false });
    expect(joined.room.members[1].combat).toBeGreaterThan(90);
    await a.next((m) => m.t === 'room' && m.room.members.length === 2);

    // Non-host start → error
    b.send({ t: 'start' });
    expect((await b.next('error')).message).toMatch(/host/i);

    // Host start before guest ready → error
    a.send({ t: 'start' });
    expect((await a.next('error')).message).toMatch(/ready/i);

    b.send({ t: 'ready', ready: true });
    await a.next((m) => m.t === 'room' && m.room.members.find((x) => x.id === helloB.you.id)?.ready === true);

    a.send({ t: 'start' });
    const running = await a.next((m) => m.t === 'room' && m.room.phase === 'running');
    expect(running.room.code).toBe(code);
    const s0 = await a.next('state');
    expect(s0.state.members).toHaveLength(2);
    const hostMember = s0.state.members.find((m) => m.id === helloA.you.id);
    // Stats come from the server-side save; the forged client member is ignored entirely.
    expect(hostMember).toMatchObject({ name: 'PqHost', role: 'fighter', isAI: false, maxHp: 99, attack: 99, strength: 99, defence: 99, tier: 'rune' });
    expect(hostMember.bonuses.att).toBeLessThan(200);
    expect(s0.state.members.find((m) => m.id === helloB.you.id).tier).toBe('rune');

    // Guest receives ticked states
    const sB = await b.next((m) => m.t === 'state' && m.state.tick >= 1);
    expect(Array.isArray(sB.events)).toBe(true);

    // Eat action: validated food from the save, acknowledged to the eater
    b.send({ t: 'eat', itemId: 'lobster', amount: 9999 });
    const ate = await b.next('ate');
    expect(ate).toMatchObject({ ok: true, itemId: 'lobster', left: 9 });
    expect(ate.heal).toBeLessThanOrEqual(12);
    const eaten = await b.next((m) => m.t === 'state' && m.events.some((e) => e.kind === 'heal' && e.source === helloB.you.id));
    expect(eaten.state.members.find((m) => m.id === helloB.you.id)).toBeTruthy();
    // Immediate second eat is on cooldown
    b.send({ t: 'eat', itemId: 'lobster' });
    expect(await b.next('ate')).toMatchObject({ ok: false, itemId: 'lobster' });

    // Joining a running party → error
    const c = connect(tokenC);
    await c.next('hello');
    c.send({ t: 'join', code, member: STRONG });
    expect((await c.next('error')).message).toMatch(/started/i);
    await c.close();

    const endA = await a.next('ended', 25000);
    const endB = await b.next('ended', 5000);
    // Real (non-forged) stats: the outcome depends on the fight; a seeded victory is covered below.
    expect(['victory', 'defeat']).toContain(endA.result);
    expect(endB.result).toBe(endA.result);
    for (const e of [endA, endB]) {
      expect(Array.isArray(e.loot.items)).toBe(true);
      if (e.result === 'victory') expect(e.loot.gp).toBeGreaterThanOrEqual(400);
      else expect(e.loot).toEqual({ gp: 0, items: [] });
    }
    await a.next((m) => m.t === 'room' && m.room.phase === 'ended');
    const back = await a.next((m) => m.t === 'room' && m.room.phase === 'lobby');
    expect(back.room.members.every((m) => !m.ready)).toBe(true);

    // Host leaves in lobby → guest becomes host
    a.send({ t: 'leave' });
    const promoted = await b.next((m) => m.t === 'room' && m.room.members.length === 1);
    expect(promoted.room.hostId).toBe(helloB.you.id);
    expect(promoted.room.members[0].isHost).toBe(true);
    expect(srv.rooms.size).toBe(1);

    // Everyone leaves → room deleted
    b.send({ t: 'leave' });
    await waitFor(() => srv.rooms.size === 0);
    await a.close();
    await b.close();
  });

  it('disconnect mid-run marks member dead and empty room is cleaned up', { timeout: 15000 }, async () => {
    const slow = createServer({ secret: 'test-secret', tickMs: 60000, logger: QUIET });
    await new Promise((r) => slow.server.listen(0, '127.0.0.1', r));
    const root = `ws://127.0.0.1:${slow.server.address().port}`;
    const mk = (t) => connect(t, root);
    try {
      const a = mk(tokenA);
      const b = mk(tokenB);
      const ha = await a.next('hello');
      const hb = await b.next('hello');
      a.send({ t: 'create', member: STRONG });
      const { room } = await a.next('room');
      b.send({ t: 'join', code: room.code, member: STRONG });
      await b.next('room');
      b.send({ t: 'ready', ready: true });
      await a.next((m) => m.t === 'room' && m.room.members.every((x) => x.isHost || x.ready));
      a.send({ t: 'start' });
      await a.next('state');
      expect(slow.rooms.get(room.code).interval).toBeTruthy();

      await a.close();
      const st = await b.next((m) => m.t === 'state' && m.state.members.some((x) => x.id === ha.you.id && !x.alive));
      expect(st.state.members.find((x) => x.id === ha.you.id).hp).toBe(0);
      const r2 = await b.next((m) => m.t === 'room' && m.room.members.length === 1);
      expect(r2.room.hostId).toBe(hb.you.id);
      expect(slow.rooms.size).toBe(1);

      await b.close();
      await waitFor(() => slow.rooms.size === 0);
    } finally {
      await slow.close();
    }
  });
});

describe('party quest: server-authoritative stats and food', () => {
  it('seeded run with saved rune gear ends in victory with loot for both players', { timeout: 20000 }, async () => {
    // mulberry32(25) is a winning seed for two level-99 rune fighters (see engine sim); no eating so rng use is fixed.
    const s1 = createServer({ secret: 'pq-win', tickMs: 5, rng: mulberry32(25), logger: QUIET });
    await new Promise((r) => s1.server.listen(0, '127.0.0.1', r));
    const port = s1.server.address().port;
    const root = `ws://127.0.0.1:${port}`;
    const http1 = `http://127.0.0.1:${port}`;
    try {
      const tokens = [];
      for (const name of ['WinA', 'WinB']) {
        const r = await fetch(`${http1}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: name, pin: '1234' }) });
        const { token } = await r.json();
        const put = await fetch(`${http1}/api/save`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ save: strongSave(name) }) });
        expect(put.status).toBe(200);
        tokens.push(token);
      }
      const a = connect(tokens[0], root);
      const b = connect(tokens[1], root);
      await a.next('hello');
      await b.next('hello');
      a.send({ t: 'create' });
      const { room } = await a.next('room');
      b.send({ t: 'join', code: room.code });
      await b.next('room');
      b.send({ t: 'ready', ready: true });
      await a.next((m) => m.t === 'room' && m.room.members.length === 2 && m.room.members.every((x) => x.isHost || x.ready));
      a.send({ t: 'start' });
      const endA = await a.next('ended', 15000);
      const endB = await b.next('ended', 5000);
      expect(endA.result).toBe('victory');
      expect(endB.result).toBe('victory');
      for (const e of [endA, endB]) expect(e.loot.gp).toBeGreaterThanOrEqual(400);
      await a.close();
      await b.close();
    } finally {
      await s1.close();
    }
  });

  it('uses starter stats without a save, validates food, enforces cooldown and food budget', { timeout: 15000 }, async () => {
    const s2 = createServer({ secret: 'pq-food', tickMs: 60000, logger: QUIET, pqEatCooldownMs: 50 });
    await new Promise((r) => s2.server.listen(0, '127.0.0.1', r));
    const port = s2.server.address().port;
    const root = `ws://127.0.0.1:${port}`;
    try {
      const reg = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Starter', pin: '1234' }),
      });
      const { token } = await reg.json();
      const a = connect(token, root);
      const hello = await a.next('hello');
      a.send({ t: 'create', member: STRONG });
      const created = await a.next('room');
      expect(created.room.members[0].combat).toBeLessThan(10);
      a.send({ t: 'start' });
      const s0 = await a.next('state');
      const me = s0.state.members.find((m) => m.id === hello.you.id);
      expect(me).toMatchObject({ maxHp: 10, attack: 1, strength: 1, defence: 1, tier: 'bronze' });

      // Unknown / non-food items are rejected
      for (const itemId of ['excalibur', 'rune_body', 'raw_shrimp', '__proto__', undefined]) {
        a.send({ t: 'eat', itemId, amount: 30 });
        expect(await a.next('ate')).toMatchObject({ ok: false });
      }
      // Starter bag: 3 shrimp, 2 bread. Lobster isn't in the save.
      a.send({ t: 'eat', itemId: 'lobster' });
      expect(await a.next('ate')).toMatchObject({ ok: false });
      const eatOne = async (itemId) => {
        await new Promise((r) => setTimeout(r, 60));
        a.send({ t: 'eat', itemId });
        return a.next('ate');
      };
      for (let i = 0; i < 3; i++) expect(await eatOne('shrimp')).toMatchObject({ ok: true, left: 2 - i });
      expect(await eatOne('shrimp')).toMatchObject({ ok: false });
      expect(await eatOne('bread')).toMatchObject({ ok: true, left: 1 });
      await a.close();
    } finally {
      await s2.close();
    }
  });
});

describe('auth hardening', () => {
  it('trust proxy is a single hop, not "true"', () => {
    expect(srv.app.get('trust proxy')).toBe(1);
  });

  it('PIN hashing is async and does not block the event loop', async () => {
    const pending = hashPin('1234');
    expect(pending).toBeInstanceOf(Promise);
    let ran = false;
    setImmediate(() => (ran = true));
    const { salt, hash } = await pending;
    expect(ran).toBe(true);
    ran = false;
    const v = verifyPin('1234', salt, hash);
    setImmediate(() => (ran = true));
    expect(await v).toBe(true);
    expect(ran).toBe(true);
    expect(await verifyPin('9999', salt, hash)).toBe(false);
  });

  it('rate limiter map is bounded', () => {
    const rl = createRateLimiter({ max: 2, windowMs: 1000, maxKeys: 50 });
    for (let i = 0; i < 500; i++) rl.hit(`k${i}`, 0);
    expect(rl.size).toBeLessThanOrEqual(50);
    rl.hit('x', 0);
    rl.hit('x', 0);
    expect(rl.isBlocked('x', 10)).toBe(true);
    expect(rl.isBlocked('x', 1000)).toBe(false);
  });

  it('rate-limits register and login with independent per-username and per-IP buckets', { timeout: 20000 }, async () => {
    const s3 = createServer({
      secret: 'rl',
      logger: QUIET,
      rateLimits: {
        registerIp: { max: 3, windowMs: 600000 },
        registerUser: { max: 2, windowMs: 600000 },
        loginUser: { max: 3, windowMs: 600000 },
        loginIp: { max: 6, windowMs: 600000 },
      },
    });
    await new Promise((r) => s3.server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${s3.server.address().port}`;
    const post = async (path, body) => (await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status;
    try {
      // Register: per-username (2 attempts on the same name), then per-IP (3 total).
      expect(await post('/api/auth/register', { username: 'RlUser', pin: '1234' })).toBe(201);
      expect(await post('/api/auth/register', { username: 'rluser', pin: '1234' })).toBe(409);
      expect(await post('/api/auth/register', { username: 'RLUSER', pin: '1234' })).toBe(429);
      expect(await post('/api/auth/register', { username: 'RlOther', pin: '1234' })).toBe(201);
      expect(await post('/api/auth/register', { username: 'RlThird', pin: '1234' })).toBe(429);

      // Login: parallel failures can't exceed the per-username bucket.
      const burst = await Promise.all(Array.from({ length: 8 }, () => post('/api/auth/login', { username: 'RlUser', pin: '0000' })));
      expect(burst.filter((c) => c === 401).length).toBe(3);
      expect(burst.filter((c) => c === 429).length).toBe(5);
      expect(await post('/api/auth/login', { username: 'RlUser', pin: '1234' })).toBe(429);
      // Another username from the same IP still works until the per-IP bucket fills.
      expect(await post('/api/auth/login', { username: 'RlOther', pin: '1234' })).toBe(200);
      for (let i = 0; i < 3; i++) expect(await post('/api/auth/login', { username: `Ghost${i}`, pin: '0000' })).toBe(401);
      expect(await post('/api/auth/login', { username: 'RlOther', pin: '1234' })).toBe(429);
    } finally {
      await s3.close();
    }
  });
});

describe('v3: starter gold, Mining & save migration (backend)', () => {
  const v1Save = (name) => ({
    version: 1,
    name,
    xp: { attack: xpForLevel(20), strength: xpForLevel(20), defence: xpForLevel(20), hitpoints: xpForLevel(20), woodcutting: 0, fishing: 0, cooking: 0 },
    hp: 20,
    gp: 4321,
    inventory: [],
    bank: {},
    equipment: {},
    stats: { kills: {}, deaths: 0, pqClears: 0, itemsCooked: 0, logsCut: 0, fishCaught: 0 },
  });

  it('new accounts get a 500 GP starter save that round-trips through the server', async () => {
    const t = await register('StarterGp');
    expect((await api('GET', '/api/save', undefined, t)).json.save).toBeNull();
    const fresh = newPlayer('StarterGp');
    expect(fresh.gp).toBe(500);
    expect((await api('PUT', '/api/save', { save: fresh }, t)).status).toBe(200);
    const got = await api('GET', '/api/save', undefined, t);
    expect(got.json.save.gp).toBe(500);
    expect(got.json.save.xp.mining).toBe(0);
  });

  it('migrates a v1 save on PUT and counts Mining in the leaderboard Total Level', async () => {
    const t = await register('VetMiner');
    expect((await api('PUT', '/api/save', { save: v1Save('VetMiner') }, t)).status).toBe(200);
    const got = await api('GET', '/api/save', undefined, t);
    expect(got.json.save.xp.mining).toBe(0);
    expect(got.json.save.version).toBe(4);
    expect(got.json.save.gp).toBe(4321);
    const lb = await api('GET', '/api/leaderboard?limit=100');
    const row = lb.json.entries.find((e) => e.username === 'VetMiner');
    // 4 combat skills at 20 + 5 remaining skills at 1
    expect(row.totalLevel).toBe(87);

    const mined = { ...got.json.save, xp: { ...got.json.save.xp, mining: xpForLevel(50) } };
    expect((await api('PUT', '/api/save', { save: mined }, t)).status).toBe(200);
    const lb2 = await api('GET', '/api/leaderboard?limit=100');
    expect(lb2.json.entries.find((e) => e.username === 'VetMiner').totalLevel).toBe(87 + 49);
  });

  it('migrateSaves rewrites stored v1 rows once (idempotent) and fixes leaderboard columns', async () => {
    const { openDb } = await import('../server/db.js');
    const { migrateSaves } = await import('../server/app.js');
    const db = openDb(':memory:');
    db.prepare('INSERT INTO users (username_key, display, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)').run('old', 'Old', 's', 'h', 1);
    db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)').run(
      'old', JSON.stringify(v1Save('Old')), 5, 0, 83, 0,
    );
    db.prepare('INSERT INTO saves (username_key, data, updated_at) VALUES (?, ?, ?)').run('junk', '{not json', 6);
    expect(migrateSaves(db, QUIET)).toBe(1);
    const row = db.prepare('SELECT data, updated_at, total_level, combat_level FROM saves WHERE username_key = ?').get('old');
    const data = JSON.parse(row.data);
    expect(data.xp.mining).toBe(0);
    expect(data.gp).toBe(4321);
    expect(row.total_level).toBe(87);
    expect(row.combat_level).toBeGreaterThan(3);
    expect(row.updated_at).toBe(5);
    expect(migrateSaves(db, QUIET)).toBe(0);
    // unparseable rows are left alone, never crash the server
    expect(db.prepare('SELECT data FROM saves WHERE username_key = ?').get('junk').data).toBe('{not json');
    db.close();
  });

  it('migrateSaves is versioned with PRAGMA user_version and runs only once per database', async () => {
    const { openDb } = await import('../server/db.js');
    const { migrateSaves, SAVE_SCHEMA_VERSION } = await import('../server/app.js');
    const db = openDb(':memory:');
    const version = () => db.prepare('PRAGMA user_version').get().user_version;
    expect(version()).toBe(0);
    const insert = db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('a', JSON.stringify(v1Save('A')), 1, 0, 83, 0);
    expect(migrateSaves(db, QUIET)).toBe(1);
    expect(SAVE_SCHEMA_VERSION).toBe(4);
    expect(version()).toBe(4);
    // A later restart does not scan the table at all: a stale row written behind its back stays untouched.
    insert.run('b', JSON.stringify(v1Save('B')), 2, 0, 83, 0);
    const prepared = [];
    const orig = db.prepare.bind(db);
    db.prepare = (sql) => (prepared.push(sql), orig(sql));
    expect(migrateSaves(db, QUIET)).toBe(0);
    db.prepare = orig;
    expect(prepared.some((sql) => /FROM saves/i.test(sql))).toBe(false);
    expect(JSON.parse(db.prepare('SELECT data FROM saves WHERE username_key = ?').get('b').data).xp.mining).toBeUndefined();
    db.close();
  });

  it('migrateSaves walks the table in bounded batches, one transaction per batch', async () => {
    const { openDb } = await import('../server/db.js');
    const { migrateSaves } = await import('../server/app.js');
    const db = openDb(':memory:');
    const insert = db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 7; i++) insert.run(`u${i}`, JSON.stringify(v1Save(`U${i}`)), i, 0, 83, 0);
    insert.run('u3x', '{broken', 99, 0, 0, 0);
    const execs = [];
    const pageSizes = [];
    const origExec = db.exec.bind(db);
    const origPrepare = db.prepare.bind(db);
    db.exec = (sql) => (execs.push(sql), origExec(sql));
    db.prepare = (sql) => {
      const stmt = origPrepare(sql);
      if (!/LIMIT \?/.test(sql)) return stmt;
      return { all: (...args) => { const rows = stmt.all(...args); pageSizes.push(rows.length); return rows; } };
    };
    expect(migrateSaves(db, QUIET, { batchSize: 3 })).toBe(7);
    db.exec = origExec;
    db.prepare = origPrepare;
    expect(Math.max(...pageSizes)).toBeLessThanOrEqual(3);
    expect(pageSizes.reduce((a, b) => a + b, 0)).toBe(8); // every row visited exactly once
    expect(execs.filter((s) => s === 'BEGIN IMMEDIATE').length).toBe(3);
    expect(execs.filter((s) => s === 'COMMIT').length).toBe(3);
    for (let i = 0; i < 7; i++) {
      const row = db.prepare('SELECT data, total_level FROM saves WHERE username_key = ?').get(`u${i}`);
      expect(JSON.parse(row.data).xp.mining).toBe(0);
      expect(row.total_level).toBe(87);
    }
    expect(db.prepare('SELECT data FROM saves WHERE username_key = ?').get('u3x').data).toBe('{broken');
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(4);
    db.close();
  });

  it('a failed batch rolls back and leaves the version unset so the next start retries', async () => {
    const { openDb } = await import('../server/db.js');
    const { migrateSaves } = await import('../server/app.js');
    const db = openDb(':memory:');
    const insert = db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 4; i++) insert.run(`r${i}`, JSON.stringify(v1Save(`R${i}`)), i, 0, 83, 0);
    const origPrepare = db.prepare.bind(db);
    let updates = 0;
    db.prepare = (sql) => {
      const stmt = origPrepare(sql);
      if (!/^UPDATE saves/.test(sql)) return stmt;
      return { run: (...args) => { if (++updates === 2) throw new Error('disk full'); return stmt.run(...args); } };
    };
    expect(() => migrateSaves(db, QUIET, { batchSize: 10 })).toThrow('disk full');
    db.prepare = origPrepare;
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(0);
    expect(JSON.parse(db.prepare('SELECT data FROM saves WHERE username_key = ?').get('r0').data).xp.mining).toBeUndefined(); // rolled back
    expect(migrateSaves(db, QUIET)).toBe(4);
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(4);
    db.close();
  });

  it('createServer migrates an existing database at startup', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { openDb } = await import('../server/db.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oakvale-v2-'));
    const dbPath = path.join(dir, 'game.db');
    const db = openDb(dbPath);
    db.prepare('INSERT INTO users (username_key, display, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)').run('legacy', 'Legacy', 's', 'h', 1);
    db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)').run(
      'legacy', JSON.stringify(v1Save('Legacy')), 5, 1, 83, 1,
    );
    db.close();
    const s = createServer({ dbPath, secret: 'x', logger: QUIET });
    try {
      await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
      const res = await fetch(`http://127.0.0.1:${s.server.address().port}/api/leaderboard`);
      const json = await res.json();
      expect(json.entries.find((e) => e.username === 'Legacy').totalLevel).toBe(87);
    } finally {
      await s.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('upgrades a version 2 database and recomputes Magic combat and total levels', async () => {
  const { openDb } = await import('../server/db.js');
  const { migrateSaves, MIGRATION_BATCH_SIZE } = await import('../server/app.js');
  const db = openDb(':memory:');
  db.exec('PRAGMA user_version = 2');
  expect(MIGRATION_BATCH_SIZE).toBe(200);
  const insert = db.prepare('INSERT INTO saves (username_key, data, updated_at) VALUES (?, ?, ?)');
  insert.run('old', JSON.stringify({ version: 2, name: 'Old', xp: { mining: xpForLevel(10) }, flags: { boost20: true } }), 1);
  insert.run('mage', JSON.stringify({ name: 'Mage', xp: { magic: xpForLevel(40) } }), 2);
  expect(migrateSaves(db, QUIET)).toBe(2);
  const row = db.prepare('SELECT * FROM saves WHERE username_key = ?');
  expect(JSON.parse(row.get('old').data)).toMatchObject({ version: 4, xp: { magic: 0, smithing: 0, ranged: 0 }, mana: 12, quests: {}, autoLoot: true, flags: { boost20: true } });
  expect(row.get('old').total_level).toBe(29);
  expect(row.get('mage')).toMatchObject({ total_level: 59, combat_level: 22 });
  expect(db.prepare('PRAGMA user_version').get().user_version).toBe(4);
  db.close();
});

describe('v4: Smithing, Ranged & Slayer save migration (backend)', () => {
  it('upgrades a version 3 database to v4 in batches, recomputing 11-skill Total Level and Ranged Combat Level', async () => {
    const { openDb } = await import('../server/db.js');
    const { migrateSaves, SAVE_SCHEMA_VERSION } = await import('../server/app.js');
    expect(SAVE_SCHEMA_VERSION).toBe(4);
    const db = openDb(':memory:');
    db.exec('PRAGMA user_version = 3');
    const insert = db.prepare('INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level) VALUES (?, ?, ?, ?, ?, ?)');
    // A v3 save exactly as the v3 client wrote it: 9 skills, no slayer / autoLoot / accessory.
    const v3 = {
      version: 3, name: 'Archer', xp: { hitpoints: xpForLevel(10), ranged: xpForLevel(60), magic: xpForLevel(5) },
      hp: 10, mana: 20, quests: { oakvale_stew: { counts: [2], completed: true } }, gp: 4321,
      inventory: [{ id: 'coal', qty: 1 }], bank: { runite_ore: 3 }, equipment: { weapon: 'bronze_weapon' },
      combatStyle: 'accurate', autoEat: true, flags: { boost40: true },
      stats: { kills: {}, deaths: 0, pqClears: 0, itemsCooked: 0, logsCut: 0, fishCaught: 0, oresMined: 0 },
    };
    insert.run('archer', JSON.stringify(v3), 1, 0, 25, 3);
    // Enough extra rows to need more than one batch.
    for (let i = 0; i < 5; i++) insert.run(`p${i}`, JSON.stringify({ version: 3, name: `P${i}`, xp: {} }), 1, 0, 0, 0);
    const execs = [];
    const origExec = db.exec.bind(db);
    db.exec = (sql) => (execs.push(sql), origExec(sql));
    expect(migrateSaves(db, QUIET, { batchSize: 2 })).toBe(6);
    expect(execs.filter((s) => s === 'BEGIN IMMEDIATE').length).toBe(3);
    const row = db.prepare('SELECT * FROM saves WHERE username_key = ?').get('archer');
    const save = JSON.parse(row.data);
    expect(save).toMatchObject({
      version: 4, gp: 4321, autoLoot: true, bank: { runite_ore: 3 }, equipment: { weapon: 'bronze_weapon' },
      slayer: { active: null, points: 0, streak: 0, completed: 0 }, flags: { boost40: true },
      quests: { oakvale_stew: { completed: true } }, xp: { smithing: 0, ranged: xpForLevel(60) },
    });
    expect(save.inventory[0]).toEqual({ id: 'coal', qty: 1 });
    // 8 skills at level 1 + Hitpoints 10 + Ranged 60 + Magic 5 = 83.
    expect(row.total_level).toBe(83);
    // 0.25 * (1 + 10) + 0.325 * floor(60 * 1.5) = 2.75 + 29.25 = 32.
    expect(row.combat_level).toBe(32);
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(4);
    // Second start: no-op.
    expect(migrateSaves(db, QUIET)).toBe(0);
    db.close();
  });

  it('a cached v3 client gets 409 instead of overwriting a v4 save', async () => {
    const s = createServer({ secret: 'v4', logger: QUIET, tickMs: 1_000_000 });
    await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${s.server.address().port}`;
    try {
      const call = async (method, url, body, token) => {
        const res = await fetch(base + url, {
          method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, json: await res.json() };
      };
      const { json } = await call('POST', '/api/auth/register', { username: 'Smith', pin: '1234' });
      const v4 = { ...newPlayer('Smith'), gp: 777 };
      v4.xp.smithing = xpForLevel(30);
      expect((await call('PUT', '/api/save', { save: v4 }, json.token)).status).toBe(200);
      const v3Client = { ...v4, version: 3, gp: 1 };
      delete v3Client.slayer;
      delete v3Client.autoLoot;
      const res = await call('PUT', '/api/save', { save: v3Client }, json.token);
      expect(res.status).toBe(409);
      const got = await call('GET', '/api/save', undefined, json.token);
      expect(got.json.save).toMatchObject({ version: 4, gp: 777, xp: { smithing: xpForLevel(30) } });
      const lb = await call('GET', '/api/leaderboard');
      // 10 skills at 1 + HP 10 → 20, Smithing 30 adds 29.
      expect(lb.json.entries[0]).toMatchObject({ username: 'Smith', totalLevel: 20 + 29 });
    } finally {
      await s.close();
    }
  });
});
