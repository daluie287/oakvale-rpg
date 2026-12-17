import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

export const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
export const PIN_RE = /^\d{4}$/;
export const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/**
 * Hash a PIN with scrypt on the libuv threadpool (never blocks the event loop / PQ ticks).
 * @param {string} pin
 * @returns {Promise<{salt: string, hash: string}>}
 */
export async function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = /** @type {Buffer} */ (await scrypt(pin, salt, 64)).toString('hex');
  return { salt, hash };
}

/** @returns {Promise<boolean>} */
export async function verifyPin(pin, salt, hash) {
  const expected = Buffer.from(hash, 'hex');
  const actual = /** @type {Buffer} */ (await scrypt(pin, salt, 64));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function sign(secret, payloadPart) {
  return crypto.createHmac('sha256', secret).update(payloadPart).digest();
}

/** @returns {string} */
export function createToken(secret, usernameKey, display, now = Date.now()) {
  const payload = b64u(JSON.stringify({ u: usernameKey, d: display, exp: now + TOKEN_TTL_MS }));
  return `${payload}.${b64u(sign(secret, payload))}`;
}

/** @returns {{u: string, d: string, exp: number} | null} */
export function verifyToken(secret, token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, sig] = parts;
  const expected = sign(secret, payload);
  let given;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data.u !== 'string' || typeof data.d !== 'string' || typeof data.exp !== 'number') return null;
    if (data.exp < now) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Fixed-window in-memory rate limiter with a bounded key map.
 * `hit()` records an attempt up-front (so concurrent async requests can't all
 * slip past the check), `undo()` releases it (e.g. on a successful login).
 */
export function createRateLimiter({ max = 10, windowMs = 10 * 60 * 1000, maxKeys = 10000 } = {}) {
  /** @type {Map<string, {count: number, first: number}>} */
  const buckets = new Map();
  const get = (key, now) => {
    const e = buckets.get(key);
    if (e && now - e.first >= windowMs) {
      buckets.delete(key);
      return undefined;
    }
    return e;
  };
  const evict = (now) => {
    for (const [k, v] of buckets) if (now - v.first >= windowMs) buckets.delete(k);
    // Still full: drop the oldest entries (Map iterates in insertion order).
    while (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
  };
  return {
    max,
    isBlocked(key, now = Date.now()) {
      const e = get(key, now);
      return !!e && e.count >= max;
    },
    hit(key, now = Date.now()) {
      const e = get(key, now);
      if (e) e.count++;
      else {
        if (buckets.size >= maxKeys) evict(now);
        buckets.set(key, { count: 1, first: now });
      }
    },
    undo(key, now = Date.now()) {
      const e = get(key, now);
      if (!e) return;
      if (--e.count <= 0) buckets.delete(key);
    },
    reset(key) {
      buckets.delete(key);
    },
    get size() {
      return buckets.size;
    },
  };
}

/** Default auth limits; override via createServer({ rateLimits }). */
export const DEFAULT_RATE_LIMITS = {
  /** Failed logins per username (any IP). */
  loginUser: { max: 10, windowMs: 10 * 60 * 1000 },
  /** Failed logins per IP (any username). */
  loginIp: { max: 50, windowMs: 10 * 60 * 1000 },
  /** Registration attempts per username. */
  registerUser: { max: 5, windowMs: 60 * 60 * 1000 },
  /** Registration attempts per IP. */
  registerIp: { max: 20, windowMs: 60 * 60 * 1000 },
};
