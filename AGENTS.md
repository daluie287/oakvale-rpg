# AGENTS.md — Oakvale RPG

Guidance for AI coding agents working in this repo.

## Hard rules
- **Never create or modify `.github/workflows/`** — the deploy token has no `workflow` scope. Deploy GitHub Pages with `npm run deploy:pages` instead.
- The frontend must stay **100 % offline-capable**: no CDNs, web fonts, remote images/models/textures. All art is procedural Three.js geometry, `<canvas>`-generated `CanvasTexture`s (`src/world/textures.ts`) or inline SVG; fonts are system serif/monospace stacks.
- Keep `base: process.env.VITE_BASE_PATH ?? './'` in `vite.config.ts` and relative paths in `index.html`, `manifest.webmanifest` and `public/sw.js`.
- Game rules belong in **`src/engine/`** as pure functions (inputs → new state + events, injected `Rng`). UI/React code must not implement game math.
- `src/engine/pq.ts` (and everything it imports) is loaded directly by Node via type-stripping: use only erasable TS syntax (no `enum`, `namespace`, parameter properties) and explicit `.ts` import extensions.

## Commands
- `npm test` — vitest (engine + backend HTTP/WS). Must pass.
- `npm run build` — `tsc -b` + Vite build. Must have 0 errors.
- `npm run dev` / `npm run dev:server` / `npm start`.

## Architecture
- `src/engine/` — `xp.ts` (curve, combat level, 8 skills incl. `mining`), `items.ts` (gear, ores, pickaxes), `monsters.ts` (zones), `inventory.ts` (28 slots), `economy.ts` (bank/equip/shop), `combat.ts` (tick resolution), `skilling.ts` (trees, fishing, ore rocks, `bestPickaxe`, `skillTickMs`, cooking), `pq.ts` (Party Quest state machine), `player.ts` (save model v2, `STARTER_GP = 500`, `sanitizePlayer` = v1→v2 migration; it keeps only known `flags` such as `boost20`), `boost.ts` (one-time Level 20 boost for `BOOST_ACCOUNTS` / `?boost=20`, applied on entering the game by `src/lib/enterGame.ts`).
- `src/lib/serverLoad.ts` — server-mode load/sync: `pickServerPlayer` (server save vs device backup → `synced` / `ahead` / `unverified`), `reconcileUnverified` + `createServerUploader` (when the GET failed, re-fetch before the first upload and adopt a real server save instead of overwriting it; the boost is deferred until then; a blank stand-in is never written as a backup). `ahead` / `unverified` loads are marked dirty on mount.
- `src/lib/selection.ts` — action-sheet selections pin the item id with the slot index (`useSlotSelection`, `useBankSelection`); if background activity changes or empties the slot, the sheet closes.
- `src/world/SceneManager.ts` — owns renderer (ACES, soft shadows), camera follow, actors, tap-to-walk and picking; React talks to it imperatively via `WorldViewport3D`. Geometries/materials are cached in `builders.ts` and disposed on unmount (`disposeCaches()` + `disposeTextures()`). The constructor is exception-safe (a failed init disposes the renderer and removes the canvas before rethrowing). `constants.ts` is three-free so Three.js stays in a lazy chunk; it also holds `renderPreset` (touch / narrow screens: pixel ratio ≤ 1.5, 512² shadow map; desktop ≤ 2, 1024²) and `PLAYER_WALK_SPEED`.
- Shadows are **opt-in**: zone meshes only cast if they (or an ancestor) are flagged with `caster()` from `props.ts` (resource trees/rocks, buildings, bridges, pillars); repeated decor uses `instanced()` (`InstancedMesh`). Keep each zone ≤ 80 casters — `tests/worldScene.test.ts` enforces it (it fakes the WebGL renderer + 2D canvas so `SceneManager` runs in jsdom).
- `src/world/characters.ts` — sculpted player/monster rigs + `animateRig` (idle, walk, attack, chop/mine/fish) + `showTool`.
- `src/world/props.ts` / `zones.ts` / `textures.ts` — trees, ore boulders, fishing spots, river + bridges, sky dome, zone builders, procedural canvas textures.
- `src/world/navigation.ts` — **pure, three-free** walkable bounds, river/lava bands, bridges, building + solid-scenery blockers (`buildings` / `blockers`, `wallFootprint`; fence, barricade and pillar positions live here and `zones.ts` places props from them), `clampToWalkable`, `findPath` (bridge routing + detours) and the per-zone resource/monster layout. Also used by the 2D fallback and `useGameState`; tested in `tests/navigation.test.ts`.
- `src/world/fx.ts` — DOM overlay for hitsplats/XP drops shared by the 3D and 2D viewports (`FxEvent` stream with increasing ids).
- `src/game/useGameState.ts` — single 100 ms loop driving 1.8 s combat/skilling ticks (Mining uses `skillTickMs` — faster with better pickaxes). World taps go through `target(key, { walk })`, `tapResource`, `walkTo` and `arrive`: while the 3D viewport is mounted & visible (`setSceneActive`, reported by `WorldViewport3D`) actions wait for the real walk-up (18 s safety cap); in 2D or once the scene hides/unmounts they start immediately. Every activity change clears any pending walk-up.
- `server/app.js` also exports `migrateSaves(db)` — runs at startup to re-sanitize stored saves (v1→v2) and refresh leaderboard columns, once per database (`PRAGMA user_version` = `SAVE_SCHEMA_VERSION` 2), in keyset-paged batches of `MIGRATION_BATCH_SIZE`, one transaction per batch. Bump the version (and extend the function) for future save migrations.
- `server/` — `app.js` (`createServer` for tests), `index.js` (entry), `auth.js`, `db.js`, `pq-rooms.js` (authoritative PQ tick loop per room).

## Conventions
- Mobile first: touch targets ≥ 44 px, no horizontal overflow, safe-area insets.
- Per-item actions go in `ItemActionSheet` (`src/components/ItemActionSheet.tsx`): a fixed bottom sheet portalled to `<body>`, pinned above the tab bar (`.item-sheet`, `--tabbar-h`). Never render action buttons below a long grid — on iPhone they end up off-screen or under the fixed tab bar (`tests/itemSheet.test.ts`).
- `.slot` has an unlayered `box-shadow`, so Tailwind `ring-*` utilities don't show on it; use `.slot-selected`.
- Palette: bg `#1a1714`, panel `#2b251e`, border `#3d342a`, gold `#d4a843`, red splat `#b83227`, blue splat `#2968b8`, green `#3b8a3e`, text `#e8dcc8` (Tailwind tokens in `src/index.css`).
- Any change to inventory/bank/shop logic needs anti-dupe test coverage (`tests/inventory.test.ts`).
- New skills must be added to `SKILLS` (xp.ts); `sanitizePlayer` then defaults missing keys to 0 XP, so old saves migrate. Add a migration test like `tests/mining.test.ts`.
- New world props that block movement must be added as `blockers` in `navigation.ts` (or placed outside the walkable bounds) (keep ≥ 0.5 gap to bounds and the river so pathing never gets boxed in — the fuzz test enforces it).
