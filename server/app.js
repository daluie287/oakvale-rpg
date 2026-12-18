import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { sanitizePlayer, totalXp, totalLevel, playerCombatLevel } from '../src/engine/player.ts';
import { openDb } from './db.js';
import { USERNAME_RE, PIN_RE, hashPin, verifyPin, createToken, verifyToken, createRateLimiter, DEFAULT_RATE_LIMITS } from './auth.js';
import { createPQHub } from './pq-rooms.js';

/** SQLite `PRAGMA user_version` once every stored save is in the v4 format. */
export const SAVE_SCHEMA_VERSION = 4;
/** Rows re-sanitized per transaction during the startup migration. */
export const MIGRATION_BATCH_SIZE = 200;

/**
 * v1/v2/v3 -> v4 save migration: re-sanitizes stored saves so older saves gain the new skills (Mining, Magic,
 * Smithing and Ranged at 0 XP), Slayer state and auto-loot, and the leaderboard Total Level (all 11 skills) and
 * Combat Level (which now counts Ranged) are recomputed.
 *
 * Versioned with `PRAGMA user_version`: it runs once per database (later restarts are a single PRAGMA read),
 * walking the table by primary key in bounded batches — each batch in its own transaction — so memory stays
 * flat and the write lock is held only briefly. An interrupted run is safe: the version is bumped only after
 * the last batch, and re-sanitizing is idempotent.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Pick<Console,'log'|'warn'|'error'>} logger
 * @param {{ batchSize?: number }} [opts]
 * @returns {number} number of rows rewritten
 */
export function migrateSaves(db, logger = console, { batchSize = MIGRATION_BATCH_SIZE } = {}) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version >= SAVE_SCHEMA_VERSION) return 0;
  const limit = Math.max(1, Math.floor(batchSize) || MIGRATION_BATCH_SIZE);
  const page = db.prepare(
    'SELECT username_key, data, total_xp, total_level, combat_level FROM saves WHERE username_key > ? ORDER BY username_key LIMIT ?',
  );
  const update = db.prepare('UPDATE saves SET data = ?, total_xp = ?, total_level = ?, combat_level = ? WHERE username_key = ?');
  let changed = 0;
  let cursor = '';
  for (;;) {
    const rows = page.all(cursor, limit);
    if (!rows.length) break;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        let player = null;
        try {
          player = sanitizePlayer(JSON.parse(String(row.data)));
        } catch {
          player = null;
        }
        if (!player) continue; // unparseable rows are left alone
        const data = JSON.stringify(player);
        const tx = totalXp(player);
        const tl = totalLevel(player);
        const cl = playerCombatLevel(player);
        if (data === row.data && tx === row.total_xp && tl === row.total_level && cl === row.combat_level) continue;
        update.run(data, tx, tl, cl, row.username_key);
        changed++;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    cursor = String(rows[rows.length - 1].username_key);
    if (rows.length < limit) break;
  }
  db.exec(`PRAGMA user_version = ${SAVE_SCHEMA_VERSION}`);
  if (changed) logger.log(`[db] migrated ${changed} save(s) to the v4 format`);
  return changed;
}

/**
 * Build the Oakvale RPG backend without listening.
 * @param {{ dbPath?: string, secret?: string, tickMs?: number, distDir?: string, logger?: Pick<Console,'log'|'warn'|'error'>, rng?: () => number,
 *   rateLimits?: Partial<typeof DEFAULT_RATE_LIMITS>, trustProxy?: number | boolean | string, pqEatCooldownMs?: number }} [opts]
 */
/** Stored save's numeric `version`, or null if the row is unparsable / has none. */
function saveVersion(data) {
  try {
    const v = JSON.parse(data)?.version;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function createServer({
  dbPath = ':memory:',
  secret,
  tickMs = 1800,
  distDir,
  logger = console,
  rng = Math.random,
  rateLimits = {},
  pqEatCooldownMs,
  // Exactly one reverse proxy (Render, nginx…) in front of us; never trust arbitrary X-Forwarded-For chains.
  trustProxy = 1,
} = {}) {
  if (!secret) secret = crypto.randomBytes(32).toString('hex');
  const db = openDb(dbPath);
  const limits = { ...DEFAULT_RATE_LIMITS, ...rateLimits };
  const limiter = {
    loginUser: createRateLimiter(limits.loginUser),
    loginIp: createRateLimiter(limits.loginIp),
    registerUser: createRateLimiter(limits.registerUser),
    registerIp: createRateLimiter(limits.registerIp),
  };
  // Used so unknown usernames cost the same scrypt work as real ones (no timing oracle).
  const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(64) };

  const q = {
    getUser: db.prepare('SELECT username_key, display, salt, hash FROM users WHERE username_key = ?'),
    insertUser: db.prepare('INSERT INTO users (username_key, display, salt, hash, created_at) VALUES (?, ?, ?, ?, ?)'),
    getSave: db.prepare('SELECT data, updated_at FROM saves WHERE username_key = ?'),
    upsertSave: db.prepare(`INSERT INTO saves (username_key, data, updated_at, total_xp, total_level, combat_level)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(username_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at,
        total_xp = excluded.total_xp, total_level = excluded.total_level, combat_level = excluded.combat_level`),
    leaderboard: db.prepare(`SELECT u.display AS username, s.total_level, s.total_xp, s.combat_level
      FROM saves s JOIN users u ON u.username_key = s.username_key
      ORDER BY s.total_xp DESC, s.total_level DESC, s.updated_at ASC LIMIT ?`),
  };

  migrateSaves(db, logger);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);

  // CORS: frontend may be hosted elsewhere (e.g. GitHub Pages) and point at this API.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use('/api', express.json({ limit: '512kb' }));

  /** Resolve Bearer token → session payload or null. */
  const auth = (req) => {
    const h = req.get('authorization') ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    return m ? verifyToken(secret, m[1].trim()) : null;
  };
  const requireAuth = (req, res, next) => {
    const user = auth(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  };
  const creds = (body) => {
    const username = typeof body?.username === 'string' ? body.username.trim() : '';
    const pin = typeof body?.pin === 'string' ? body.pin : typeof body?.pin === 'number' ? String(body.pin) : '';
    return { username, pin };
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'oakvale-rpg', time: Date.now() });
  });

  const tooMany = (res) => res.status(429).json({ error: 'Too many attempts, try again later' });
  const clientIp = (req) => req.ip || req.socket.remoteAddress || 'unknown';

  app.post('/api/auth/register', async (req, res) => {
    const ipKey = clientIp(req);
    if (limiter.registerIp.isBlocked(ipKey)) return tooMany(res);
    const { username, pin } = creds(req.body);
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-20 letters, numbers or _' });
    if (!PIN_RE.test(pin)) return res.status(400).json({ error: 'PIN must be exactly 4 digits' });
    const key = username.toLowerCase();
    if (limiter.registerUser.isBlocked(key)) return tooMany(res);
    limiter.registerIp.hit(ipKey);
    limiter.registerUser.hit(key);
    if (q.getUser.get(key)) return res.status(409).json({ error: 'That username is taken' });
    const { salt, hash } = await hashPin(pin);
    try {
      q.insertUser.run(key, username, salt, hash, Date.now());
    } catch (err) {
      if (String(err?.message).includes('UNIQUE')) return res.status(409).json({ error: 'That username is taken' });
      throw err;
    }
    res.status(201).json({ token: createToken(secret, key, username), username });
  });

  app.post('/api/auth/login', async (req, res) => {
    const { username, pin } = creds(req.body);
    const key = username.toLowerCase().slice(0, 64);
    const ipKey = clientIp(req);
    if (limiter.loginIp.isBlocked(ipKey) || limiter.loginUser.isBlocked(key)) return tooMany(res);
    // Reserve the attempt before the async hash so parallel requests can't bypass the limit.
    limiter.loginIp.hit(ipKey);
    limiter.loginUser.hit(key);
    const valid = USERNAME_RE.test(username) && PIN_RE.test(pin);
    const user = valid ? q.getUser.get(key) : undefined;
    const ok = valid && (await verifyPin(pin, user?.salt ?? DUMMY.salt, user?.hash ?? DUMMY.hash)) && !!user;
    if (!ok) return res.status(401).json({ error: 'Wrong username or PIN' });
    limiter.loginIp.undo(ipKey);
    limiter.loginUser.undo(key);
    res.json({ token: createToken(secret, user.username_key, user.display), username: user.display });
  });

  /** Server-side save for a user (sanitized), or null if they have none yet. */
  const loadPlayer = (usernameKey) => {
    const row = q.getSave.get(usernameKey);
    if (!row) return null;
    try {
      return sanitizePlayer(JSON.parse(row.data));
    } catch {
      return null;
    }
  };

  app.get('/api/save', requireAuth, (req, res) => {
    const row = q.getSave.get(req.user.u);
    if (!row) return res.json({ save: null, updatedAt: null });
    let save = null;
    try {
      save = JSON.parse(row.data);
    } catch {}
    res.json({ save, updatedAt: row.updated_at });
  });

  app.put('/api/save', requireAuth, (req, res) => {
    const player = sanitizePlayer(req.body?.save);
    if (!player) return res.status(400).json({ error: 'Invalid save' });
    const user = q.getUser.get(req.user.u);
    if (!user) return res.status(401).json({ error: 'Account no longer exists' });
    // A cached older client (e.g. v3) must never overwrite a newer stored save: migration only
    // runs forward on the read path, so a downgrade would silently drop v4 progress (Smithing, Ranged, Slayer).
    const existing = q.getSave.get(user.username_key);
    const storedVersion = existing ? saveVersion(existing.data) : null;
    if (storedVersion !== null) {
      const incoming = req.body.save.version;
      if (typeof incoming !== 'number' || !Number.isFinite(incoming) || incoming < storedVersion) {
        return res.status(409).json({ error: 'Save version outdated — please refresh the app.' });
      }
    }
    player.name = user.display;
    const now = Date.now();
    q.upsertSave.run(user.username_key, JSON.stringify(player), now, totalXp(player), totalLevel(player), playerCombatLevel(player));
    res.json({ ok: true, updatedAt: now });
  });

  app.get('/api/leaderboard', (req, res) => {
    const n = Number.parseInt(String(req.query.limit ?? '20'), 10);
    const limit = Number.isFinite(n) ? Math.max(1, Math.min(100, n)) : 20;
    const entries = q.leaderboard.all(limit).map((r, i) => ({
      rank: i + 1,
      username: r.username,
      totalLevel: r.total_level,
      totalXp: r.total_xp,
      combatLevel: r.combat_level,
    }));
    res.json({ entries });
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (distDir && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir, { index: 'index.html' }));
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // JSON error handler (bad JSON, payload too large, etc.)
  app.use((err, _req, res, _next) => {
    const status = typeof err?.status === 'number' ? err.status : typeof err?.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 500) logger.error('[http]', err);
    res.status(status).json({ error: status === 413 ? 'Payload too large' : status < 500 ? 'Bad request' : 'Server error' });
  });

  const server = http.createServer(app);
  const hub = createPQHub({ httpServer: server, secret, tickMs, rng, logger, loadPlayer, eatCooldownMs: pqEatCooldownMs });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await hub.close();
    await new Promise((resolve) => {
      if (!server.listening) return resolve(undefined);
      server.close(() => resolve(undefined));
      server.closeAllConnections?.();
    });
    db.close();
  }

  return { app, server, wss: hub.wss, rooms: hub.rooms, db, limiter, close };
}
