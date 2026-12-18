/* Oakvale RPG service worker — offline-first app shell. All paths are relative
   to the SW scope so it works on GitHub Pages sub-paths and at the root.

   Cache names are namespaced with CACHE_PREFIX: several apps can share one
   origin (e.g. <user>.github.io/oakvale-rpg and /travel-app), and caches are
   per-origin, so we must only ever touch caches we own. */
const CACHE_PREFIX = 'oakvale-rpg-';
// `npm run build` (scripts/generate-sw-manifest.mjs) appends a content hash so each deploy gets a fresh cache.
const VERSION = CACHE_PREFIX + 'v1' + "-b42b3d3aa0";
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];
// Every emitted JS/CSS/HTML/icon file (incl. the lazy WorldViewport3D chunk), injected at build time.
const BUILD_ASSETS = [
  "./assets/WorldViewport3D-Ceg0CEyv.js",
  "./assets/index-BLQbr2tM.css",
  "./assets/index-D7J3L6sw.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon.svg",
  "./index.html",
  "./manifest.webmanifest"
];
// Legacy cache names from before namespacing that are known to be ours.
const LEGACY_CACHES = ['oakvale-v1'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll([...new Set([...SHELL, ...BUILD_ASSETS])]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== VERSION && (k.startsWith(CACHE_PREFIX) || LEGACY_CACHES.includes(k)))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache the multiplayer API or websockets.
  if (url.pathname.includes('/api/') || url.pathname.includes('/ws/')) return;

  // Navigations: network first (fresh deploys), fall back to cached shell offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Only cache real HTML pages — never a 404/500 page or a redirect to something else.
          const type = res.headers.get('content-type') || '';
          if (res.ok && type.includes('text/html')) {
            const copy = res.clone();
            event.waitUntil(caches.open(VERSION).then((c) => c.put('./index.html', copy)));
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./'))),
    );
    return;
  }

  // Static assets (hashed by Vite): cache first, then network + store.
  event.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            event.waitUntil(caches.open(VERSION).then((c) => c.put(req, copy)));
          }
          return res;
        }),
    ),
  );
});
