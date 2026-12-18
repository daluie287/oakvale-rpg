import { newPlayer, sanitizePlayer, type Player } from '../engine/player.ts';

const ACCOUNTS_KEY = 'oakvale.accounts.v1';
const SETTINGS_KEY = 'oakvale.settings.v1';
const SESSION_KEY = 'oakvale.session.v1';
export const GUEST_NAME = 'Guest';

export interface LocalAccount {
  display: string;
  salt: string;
  hash: string;
  save: Player | null;
  updatedAt: number;
}

export interface Settings {
  serverUrl: string;
  use3D: boolean;
  sound: boolean;
  music: boolean;
}

export type Session =
  | { mode: 'local'; username: string; guest: boolean }
  | { mode: 'server'; username: string; token: string; serverUrl: string };

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked (private mode) — game still runs in-memory */
  }
}

// ----------------------------------------------------------- hashing

function toHex(buf: ArrayBuffer | Uint8Array): string {
  return Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function randomSalt(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return toHex(a);
}

/** Salted, iterated SHA-256 of the PIN (local-only protection against casual snooping). */
export async function hashPin(pin: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  if (globalThis.crypto?.subtle) {
    let data: ArrayBuffer = enc.encode(`${salt}:${pin}`).buffer as ArrayBuffer;
    for (let i = 0; i < 2000; i++) data = await crypto.subtle.digest('SHA-256', data);
    return toHex(data);
  }
  // Fallback for insecure contexts (e.g. http LAN testing): FNV-1a rounds.
  let h = 0x811c9dc5;
  const s = `${salt}:${pin}`;
  for (let r = 0; r < 5000; r++) for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i) ^ r, 16777619) >>> 0;
  return `fnv${h.toString(16)}`;
}

// ----------------------------------------------------------- accounts

export function loadAccounts(): Record<string, LocalAccount> {
  return readJson<Record<string, LocalAccount>>(ACCOUNTS_KEY, {});
}

function saveAccounts(a: Record<string, LocalAccount>) {
  writeJson(ACCOUNTS_KEY, a);
}

export function listLocalAccounts(): string[] {
  return Object.values(loadAccounts()).map((a) => a.display);
}

export async function localRegister(username: string, pin: string): Promise<Player> {
  const accounts = loadAccounts();
  const key = username.toLowerCase();
  if (accounts[key]) throw new Error('That name is already taken on this device.');
  const salt = randomSalt();
  const player = newPlayer(username);
  accounts[key] = { display: username, salt, hash: await hashPin(pin, salt), save: player, updatedAt: Date.now() };
  saveAccounts(accounts);
  return player;
}

export async function localLogin(username: string, pin: string): Promise<Player> {
  const accounts = loadAccounts();
  const acc = accounts[username.toLowerCase()];
  if (!acc) throw new Error('No account with that name on this device.');
  if ((await hashPin(pin, acc.salt)) !== acc.hash) throw new Error('Incorrect PIN.');
  return sanitizePlayer(acc.save) ?? newPlayer(acc.display);
}

export function localSave(username: string, player: Player) {
  const accounts = loadAccounts();
  const key = username.toLowerCase();
  if (!accounts[key]) return;
  accounts[key] = { ...accounts[key], save: player, updatedAt: Date.now() };
  saveAccounts(accounts);
}

export function loadGuest(): Player {
  return sanitizePlayer(readJson<unknown>('oakvale.guest.v1', null)) ?? newPlayer(GUEST_NAME);
}

export function saveGuest(player: Player) {
  writeJson('oakvale.guest.v1', player);
}

/** Server-mode offline backup so a flaky connection never loses progress. */
export function saveServerBackup(username: string, player: Player) {
  writeJson(`oakvale.srvbackup.${username.toLowerCase()}`, player);
}
export function loadServerBackup(username: string): Player | null {
  return sanitizePlayer(readJson<unknown>(`oakvale.srvbackup.${username.toLowerCase()}`, null));
}

// ----------------------------------------------------------- settings & session

export function loadSettings(): Settings {
  const s = readJson<Partial<Settings>>(SETTINGS_KEY, {});
  return { serverUrl: typeof s.serverUrl === 'string' ? s.serverUrl : '', use3D: s.use3D !== false, sound: s.sound !== false, music: s.music !== false };
}

export function saveSettings(s: Settings) {
  writeJson(SETTINGS_KEY, s);
}

export function loadSession(): Session | null {
  return readJson<Session | null>(SESSION_KEY, null);
}

export function saveSession(s: Session | null) {
  if (s) writeJson(SESSION_KEY, s);
  else localStorage.removeItem(SESSION_KEY);
}

// ----------------------------------------------------------- export / import

export function exportSave(player: Player): string {
  return JSON.stringify({ game: 'oakvale-rpg', version: 2, exportedAt: new Date().toISOString(), player }, null, 2);
}

export function importSave(text: string): Player {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That isn\u2019t valid JSON.');
  }
  const obj = parsed as { player?: unknown };
  const p = sanitizePlayer(obj && typeof obj === 'object' && 'player' in obj ? obj.player : parsed);
  if (!p) throw new Error('That doesn\u2019t look like an Oakvale save.');
  return p;
}
