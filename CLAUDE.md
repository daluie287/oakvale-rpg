# CLAUDE.md

Read **AGENTS.md** first — it contains the hard rules (no `.github/workflows`, offline-only assets, pure engine) and the architecture map. Summary:

- Stack: React 19 + TS + Vite + Tailwind v4 + Three.js frontend; Node 24 Express + `node:sqlite` + `ws` backend in `server/`.
- Verify every change with `npm test` and `npm run build` (both must be clean).
- Game math lives in `src/engine/` (pure, deterministic with injected RNG) — add tests in `tests/` alongside changes.
- `src/engine/pq.ts` is shared with the server through Node type-stripping: erasable TS syntax only, `.ts` import extensions.
- Three.js code stays behind the lazy `WorldViewport3D` chunk; import `PLAYER_KEY`/`webglAvailable` from `src/world/constants.ts` elsewhere.
- Never commit secrets, `data/`, or `dist/`.
