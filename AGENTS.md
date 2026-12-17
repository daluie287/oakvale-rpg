# AGENTS.md — Oakvale RPG

Guidance for AI coding agents working in this repo.

## Hard rules
- **Never create or modify `.github/workflows/`** — the deploy token has no `workflow` scope. Deploy GitHub Pages with `npm run deploy:pages` instead.
- The frontend must stay **100 % offline-capable**: no CDNs, web fonts, remote images/models/textures. All art is procedural Three.js geometry or inline SVG; fonts are system serif/monospace stacks.
- Keep `base: process.env.VITE_BASE_PATH ?? './'` in `vite.config.ts` and relative paths in `index.html`, `manifest.webmanifest` and `public/sw.js`.
- Game rules belong in **`src/engine/`** as pure functions (inputs → new state + events, injected `Rng`). UI/React code must not implement game math.
- `src/engine/pq.ts` (and everything it imports) is loaded directly by Node via type-stripping: use only erasable TS syntax (no `enum`, `namespace`, parameter properties) and explicit `.ts` import extensions.

## Commands
- `npm test` — vitest (engine + backend HTTP/WS). Must pass.
- `npm run build` — `tsc -b` + Vite build. Must have 0 errors.
- `npm run dev` / `npm run dev:server` / `npm start`.

## Architecture
- `src/engine/` — `xp.ts` (curve, combat level), `items.ts`, `monsters.ts` (zones), `inventory.ts` (28 slots), `economy.ts` (bank/equip/shop), `combat.ts` (tick resolution), `skilling.ts`, `pq.ts` (Party Quest state machine), `player.ts` (save model + `sanitizePlayer`).
- `src/world/SceneManager.ts` — owns renderer/camera/actors; React talks to it imperatively via `WorldViewport3D`. Geometries/materials are cached in `builders.ts` and disposed on unmount. `constants.ts` is three-free so Three.js stays in a lazy chunk.
- `src/world/fx.ts` — DOM overlay for hitsplats/XP drops shared by the 3D and 2D viewports (`FxEvent` stream with increasing ids).
- `src/game/useGameState.ts` — single 100 ms loop driving 1.8 s combat/skilling ticks.
- `server/` — `app.js` (`createServer` for tests), `index.js` (entry), `auth.js`, `db.js`, `pq-rooms.js` (authoritative PQ tick loop per room).

## Conventions
- Mobile first: touch targets ≥ 44 px, no horizontal overflow, safe-area insets.
- Palette: bg `#1a1714`, panel `#2b251e`, border `#3d342a`, gold `#d4a843`, red splat `#b83227`, blue splat `#2968b8`, green `#3b8a3e`, text `#e8dcc8` (Tailwind tokens in `src/index.css`).
- Any change to inventory/bank/shop logic needs anti-dupe test coverage (`tests/inventory.test.ts`).
