# ⚔ Oakvale RPG

A mobile-first, low-poly **3D retro RPG** inspired by classic tick-based MMOs. Train skills, fight your way from
chickens to **Emberfang the Wyrm**, and raid **The Goblin King's Vault** Party Quest with AI companions — or live
with friends over WebSockets.

- **Frontend:** React 19 · TypeScript · Vite · Tailwind CSS v4 · Three.js (all procedural geometry — zero external assets)
- **Backend (optional):** Node 24 · Express 5 · `node:sqlite` · `ws`
- **Offline-first PWA:** works fully on GitHub Pages with `localStorage` saves; add the server for accounts, cloud saves, leaderboard and live co-op.

## Quick start

```bash
npm install
npm run dev          # frontend on http://localhost:5173 (offline mode)
npm run dev:server   # optional: backend on :3000 (Vite proxies /api and /ws)
npm test             # vitest: engine + backend HTTP/WebSocket integration
npm run build        # type-check + production build into dist/
npm start            # serve dist/ + API + WebSockets from one Node process
```

Requires **Node 24+** (uses built-in `node:sqlite` and native TypeScript type-stripping so the server can import the
shared Party Quest engine from `src/engine/pq.ts`).

## Playing on iPhone

1. Open the deployed URL in Safari.
2. Share → **Add to Home Screen** for a full-screen, offline-capable app.
3. Tap **Quick Play** (guest) or create a username + 4-digit PIN.

Controls: tap a monster in the 3D world (or the quick-target buttons) to fight; drag horizontally to rotate the camera;
the ↻ button resets it. Toggle **3D/2D** in the top bar — 2D mode is also used automatically if WebGL is unavailable.

## Game overview

| Feature | Details |
| --- | --- |
| Skills | Attack, Strength, Defence, Hitpoints (starts at 10), Woodcutting, Fishing, Cooking — classic exponential XP curve, ~3× faster |
| Combat | 1.8 s ticks, accuracy vs defence rolls, Accurate / Aggressive / Defensive styles, red & blue hitsplats, XP drops, auto-eat < 40 %, flee, safe respawn |
| Zones | Oakvale Farm → Goblin Woods → Barrows Crypt → Ashen Peak (boss: Emberfang the Wyrm, Lv 45) |
| Items | 28-slot inventory (stackables stack), unlimited bank, 5 equipment slots, Bronze → Iron → Steel → Mithril → Adamant → Runite |
| Shop | Oakvale General Store & Smithy: buy gear/food, sell loot at 50 % value |
| Party Quest | 3 stages — Vault Gatekeepers → The War Shaman → King Grimgor. Solo with Sir Alan (tank) & Lyra (healer), or live co-op with up to 4 players via 4-digit room codes |

## Deploying

### GitHub Pages (static, offline mode)

`vite.config.ts` uses `base: process.env.VITE_BASE_PATH ?? './'`, so the same `dist/` works at `/oakvale-rpg/` or `/`.

```bash
npm run deploy:pages   # builds and force-pushes dist/ to the gh-pages branch
```

Then in the repo: **Settings → Pages → Deploy from a branch → `gh-pages` / root**. (No GitHub Actions workflow is used.)

### Render (full multiplayer)

`render.yaml` defines one web service that builds the frontend and runs `npm start`, serving the app, the REST API and
the `/ws/pq` WebSocket from one origin. Create a new **Blueprint** on Render pointing at this repo. `SESSION_SECRET` is
generated automatically.

> The free plan has an ephemeral disk, so the SQLite DB resets on redeploy. Clients keep a local backup of server saves
> and restore it when you log back in; attach a persistent disk and set `DB_PATH` for durable storage.

To use the Render server from the GitHub Pages build, open **Settings** in-game and set the *Multiplayer Server URL*.

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | `{ ok, name: 'oakvale-rpg', time }` |
| POST | `/api/auth/register` | `{ username, pin }` → `201 { token, username }` |
| POST | `/api/auth/login` | `{ username, pin }` → `{ token, username }` |
| GET | `/api/save` | Bearer token → `{ save, updatedAt }` |
| PUT | `/api/save` | Bearer token, `{ save }` (validated server-side) |
| GET | `/api/leaderboard?limit=20` | Ranked by total XP |
| WS | `/ws/pq?token=…` | Party Quest rooms — see `server/pq-rooms.js` |

PINs are hashed with salted `scrypt` and compared with `timingSafeEqual`; sessions are HMAC-SHA256-signed tokens.

## Project layout

```
src/engine/      pure, tested game logic (xp, combat, skilling, inventory, economy, pq)
src/world/       Three.js SceneManager, procedural builders, zones, floating-text overlay
src/components/  React UI (HUD, tabs, viewports, login, settings)
src/game/        useGameState: wires timers/ticks to the engine
src/lib/         storage (local accounts, export/import), API client
server/          Express + SQLite + WebSocket backend
tests/           vitest suites
public/          PWA manifest, service worker, icons
```
