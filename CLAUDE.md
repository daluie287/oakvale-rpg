# CLAUDE.md

Read **AGENTS.md** first — it contains the hard rules (no `.github/workflows`, offline-only assets, pure engine) and the architecture map. Summary:

- Stack: React 19 + TS + Vite + Tailwind v4 + Three.js frontend; Node 24 Express + `node:sqlite` + `ws` backend in `server/`.
- Verify every change with `npm test`, `npm run typecheck` and `npm run build` (all must be clean; typecheck covers `tests/`).
- Game math lives in `src/engine/` (pure, deterministic with injected RNG) — add tests in `tests/` alongside changes.
- `src/engine/pq.ts` is shared with the server through Node type-stripping: erasable TS syntax only, `.ts` import extensions.
- Three.js code stays behind the lazy `WorldViewport3D` chunk; import `PLAYER_KEY`/`webglAvailable` from `src/world/constants.ts` elsewhere. `src/world/navigation.ts` (tap-to-walk pathing + zone layout) is three-free and may be imported anywhere.
- v2: 8 skills (Mining added), 500 GP starter gold (`STARTER_GP`), pickaxes auto-used from bag/bank, procedural `<canvas>` textures (`src/world/textures.ts`), free tap-to-walk with river/bridge pathing. Old saves migrate via `sanitizePlayer` (server: once per DB via `PRAGMA user_version`, batched).
- 3D: shadows are opt-in (`caster()`), ≤ 80 casters per zone; solid scenery needs nav `blockers`; actions wait for the real 3D walk-up only while the scene is live (`setSceneActive`).
- v3 (3.0.0): 9 skills (Magic), mana, 5 spells, staves, 5 quests / 9 QP, NPCs and connected zone gates. 3D: `spellVfx.ts` (shared resources, scale fades, cleared per zone), Rune/Adamant tier sheen + Magic Staff hero with cast animation, stone archway gates (2 pillar casters each, pillars are nav blockers), sculpted NPCs (`npcs.ts`, never shadow casters). UI: `NpcDialogueSheet` (shared `BottomSheet` with `ItemActionSheet`), `SpellBar`/`ManaBar`, `QuestTracker`/`QuestsModal`; 2D fallback has gate buttons, NPC cards and CSS spell feedback.
- v5 (5.0.0) uses one seamless 2×2 overworld. Keep chunk origins, road corridors, lodestones and biome weights in the Three-free `src/world/overworld.ts`. Convert local positions once. Use `findWorldPath` in `navigation.ts` for border crossings. The vault stays instanced.
- `SceneManager` blends sky, sun and fog and culls distant chunks. Walking through an arch calls `regionChange` and preserves the walk path. The 2D fallback uses `travelThroughGate` and remembers the matching entrance. Both preserve piles and show the timed region banner.
- `CombatTab` opens `FastTravelSheet` via a sheet anchor. Lodestone Fast Travel uses `game.fastTravel` even for the current region. Home Teleport lands by Banker Maren. The viewport consumes teleport requests once for the blue ring, and the teleport event drives audio. Test with `tests/overworld.test.ts` and `tests/v5Ui.test.ts`.
- v4 Phase 1: 11 skills (Smithing, Ranged), bows + combat triangle, 6th `accessory` slot, rare drops & mining gems, Slayer (Master Thorne in the farm), auto-loot / ground-loot piles, save v4 (`PRAGMA user_version` 4), idempotent `applyV4Boost`.
- v4 Phase 2 (4.0.0): darker weathered armour (`ARMOR_FINISH`: metal 0.72–0.82, rough 0.32–0.42, emissive ≤ 0.04, `GUNMETAL` trim) + 3D bow with draw/release (`GearTints.bow`); Borin's furnace & anvil are `SMITHY_STATIONS` (nav blockers, tap → walk → `onStation` → Skills ▸ Smithing); `spellVfx.ts` also does arrows, 4 s rare loot beams and ground-loot piles (`setGroundLoot`, tap → `loot:` arrival); `Minimap.tsx` (canvas, ~12 Hz, pointer-events none); `src/lib/sound.ts` procedural Web Audio SFX (unlock on first gesture, `settings.sound`, Hud toggle) fed by `useGameSounds`. Tests: `tests/v4Ui.test.ts` + v4 blocks in `tests/worldScene.test.ts`.
- Never commit secrets, `data/`, or `dist/`.

### Biome soundtrack

The BGM button and Settings control music independently of SFX. After a tap, Oakvale synthesizes four original biome loops and a Party Quest battle theme entirely offline. `src/lib/music.ts` shares the iOS audio context in `src/lib/sound.ts`, crossfades over 1.5 seconds and stops scheduling while hidden.
