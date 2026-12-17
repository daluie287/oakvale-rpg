import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { collectAssets, generateSwManifest } from '../scripts/generate-sw-manifest.mjs';

const SW_SRC = fs.readFileSync(path.resolve(import.meta.dirname, '../public/sw.js'), 'utf8');

/** Load a service worker script into a sandbox with fake caches/fetch. */
function loadSw(src, { cacheNames = [], fetchImpl } = {}) {
  const listeners = {};
  const stores = new Map(cacheNames.map((n) => [n, new Map()]));
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (n) => stores.delete(n),
    open: async (n) => {
      if (!stores.has(n)) stores.set(n, new Map());
      const m = stores.get(n);
      return {
        addAll: async (urls) => urls.forEach((u) => m.set(u, 'precached')),
        put: async (k, v) => m.set(typeof k === 'string' ? k : k.url, v),
      };
    },
    match: async (k) => {
      for (const m of stores.values()) if (m.has(typeof k === 'string' ? k : k.url)) return m.get(typeof k === 'string' ? k : k.url);
      return undefined;
    },
  };
  const self = {
    location: { origin: 'https://example.github.io' },
    addEventListener: (t, f) => (listeners[t] = f),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(src, { self, caches, fetch: fetchImpl, URL, Promise, Set });
  const fire = async (type, extra = {}) => {
    const waits = [];
    let responded;
    const ev = { ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => (responded = p) };
    listeners[type](ev);
    const res = responded ? await responded : undefined;
    await Promise.all(waits);
    // allow chained waitUntil calls registered during respondWith
    await Promise.all(waits);
    return res;
  };
  return { stores, fire };
}

describe('service worker', () => {
  it('activate only deletes our own old caches, never other apps on the same origin', async () => {
    const sw = loadSw(SW_SRC, { cacheNames: ['travel-app-v3', 'workbox-precache-v2', 'oakvale-rpg-v0', 'oakvale-v1', 'oakvale-rpg-v1'] });
    await sw.fire('activate');
    expect([...sw.stores.keys()].sort()).toEqual(['oakvale-rpg-v1', 'travel-app-v3', 'workbox-precache-v2']);
  });

  it('cache name is namespaced', async () => {
    const sw = loadSw(SW_SRC);
    await sw.fire('install');
    expect([...sw.stores.keys()]).toEqual(['oakvale-rpg-v1']);
  });

  const navReq = { method: 'GET', mode: 'navigate', url: 'https://example.github.io/oakvale-rpg/' };
  const resp = (status, type) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) },
    clone() {
      return { cloned: true, status, type };
    },
  });

  it('navigation caches only ok text/html responses', async () => {
    for (const [res, cached] of [
      [resp(200, 'text/html; charset=utf-8'), true],
      [resp(404, 'text/html'), false],
      [resp(500, 'text/html'), false],
      [resp(200, 'application/json'), false],
    ]) {
      const sw = loadSw(SW_SRC, { fetchImpl: async () => res });
      expect(await sw.fire('fetch', { request: navReq })).toBe(res);
      const store = sw.stores.get('oakvale-rpg-v1');
      expect(!!store?.has('./index.html')).toBe(cached);
    }
  });
});

describe('generate-sw-manifest', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oakvale-sw-'));
    const w = (f, c = 'x') => {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), c);
    };
    w('index.html', '<!doctype html>');
    w('manifest.webmanifest', '{}');
    w('assets/index-abc123.js');
    w('assets/WorldViewport3D-def456.js');
    w('assets/index-abc123.css');
    w('assets/index-abc123.js.map');
    w('icons/icon-192.png');
    w('.git/HEAD');
    fs.copyFileSync(path.resolve(import.meta.dirname, '../public/sw.js'), path.join(dir, 'sw.js'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lists every emitted asset including the lazy 3D chunk', () => {
    expect(collectAssets(dir)).toEqual([
      './assets/WorldViewport3D-def456.js',
      './assets/index-abc123.css',
      './assets/index-abc123.js',
      './icons/icon-192.png',
      './index.html',
      './manifest.webmanifest',
    ]);
  });

  it('injects the manifest and a build id into dist/sw.js, which then precaches everything', async () => {
    const { assets, buildId } = generateSwManifest(dir);
    const out = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
    expect(out).not.toContain('__PRECACHE_MANIFEST__');
    expect(out).toContain('WorldViewport3D-def456.js');
    expect(() => generateSwManifest(dir)).toThrow(/markers/);

    const sw = loadSw(out, { cacheNames: ['oakvale-rpg-v1', 'travel-app'] });
    await sw.fire('install');
    const name = `oakvale-rpg-v1-${buildId}`;
    const cached = [...sw.stores.get(name).keys()];
    for (const a of assets) expect(cached).toContain(a);
    await sw.fire('activate');
    expect([...sw.stores.keys()].sort()).toEqual([name, 'travel-app']);
  });
});
