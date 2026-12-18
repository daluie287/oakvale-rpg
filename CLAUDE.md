# CLAUDE.md

Read **AGENTS.md** first — it contains the hard rules (no `.github/workflows`, offline-only assets, pure engine) and the architecture map. Summary:

- Stack: React 19 + TS + Vite + Tailwind v4 + Three.js frontend; Node 24 Express + `node:sqlite` + `ws` backend in `server/`.
- Verify every change with `npm test` and `npm run build` (both must be clean).
- Game math lives in `src/engine/` (pure, deterministic with injected RNG) — add tests in `tests/` alongside changes.
- `src/engine/pq.ts` is shared with the server through Node type-stripping: erasable TS syntax only, `.ts` import extensions.
- Three.js code stays behind the lazy `WorldViewport3D` chunk; import `PLAYER_KEY`/`webglAvailable` from `src/world/constants.ts` elsewhere. `src/world/navigation.ts` (tap-to-walk pathing + zone layout) is three-free and may be imported anywhere.
- v2: 8 skills (Mining added), 500 GP starter gold (`STARTER_GP`), pickaxes auto-used from bag/bank, procedural `<canvas>` textures (`src/world/textures.ts`), free tap-to-walk with river/bridge pathing. Old saves migrate via `sanitizePlayer` (server: once per DB via `PRAGMA user_version`, batched).
- 3D: shadows are opt-in (`caster()`), ≤ 80 casters per zone; solid scenery needs nav `blockers`; actions wait for the real 3D walk-up only while the scene is live (`setSceneActive`).
- Never commit secrets, `data/`, or `dist/`.
