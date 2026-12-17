import type { Player } from '../engine/player.ts';

/** Normalise a user-entered server URL; '' means same-origin. */
export function normalizeServerUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) return `https://${u}`;
  return u;
}

export function apiBase(serverUrl: string): string {
  return normalizeServerUrl(serverUrl);
}

export function wsUrl(serverUrl: string, token: string): string {
  const base = normalizeServerUrl(serverUrl) || window.location.origin;
  const u = new URL(base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/ws/pq';
  u.search = `?token=${encodeURIComponent(token)}`;
  return u.toString();
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(serverUrl: string, path: string, init: RequestInit & { token?: string; timeoutMs?: number } = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 8000);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    const res = await fetch(`${apiBase(serverUrl)}${path}`, { ...init, headers, signal: ctrl.signal });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new ApiError(body.error || `Server error (${res.status})`, res.status);
    return body;
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new Error('Server timed out.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkHealth(serverUrl: string, timeoutMs = 2500): Promise<boolean> {
  try {
    const r = await request<{ ok?: boolean; name?: string }>(serverUrl, '/api/health', { timeoutMs });
    return r.ok === true && r.name === 'oakvale-rpg';
  } catch {
    return false;
  }
}

export interface AuthResponse {
  token: string;
  username: string;
}

export const api = {
  register: (serverUrl: string, username: string, pin: string) =>
    request<AuthResponse>(serverUrl, '/api/auth/register', { method: 'POST', body: JSON.stringify({ username, pin }) }),
  login: (serverUrl: string, username: string, pin: string) =>
    request<AuthResponse>(serverUrl, '/api/auth/login', { method: 'POST', body: JSON.stringify({ username, pin }) }),
  getSave: (serverUrl: string, token: string) => request<{ save: unknown; updatedAt?: number }>(serverUrl, '/api/save', { token }),
  putSave: (serverUrl: string, token: string, save: Player, opts: { keepalive?: boolean } = {}) =>
    request<{ ok: boolean; updatedAt: number }>(serverUrl, '/api/save', {
      method: 'PUT',
      token,
      body: JSON.stringify({ save }),
      keepalive: !!opts.keepalive,
    }),
  leaderboard: (serverUrl: string) =>
    request<{ entries: { rank: number; username: string; totalLevel: number; totalXp: number; combatLevel: number }[] }>(
      serverUrl,
      '/api/leaderboard?limit=25',
    ),
};
