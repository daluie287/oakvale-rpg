# ⚔ Oakvale RPG

A mobile-first, low-poly **3D retro RPG** inspired by classic tick-based MMOs. Train skills, mine ore, fish and chop
your way around a free-roam world, fight your way from
chickens to **Emberfang the Wyrm**, and raid **The Goblin King's Vault** Party Quest with AI companions — or live
with friends over WebSockets.

- **Frontend:** React 19 · TypeScript · Vite · Tailwind CSS v4 · Three.js (procedural geometry + `<canvas>`-generated textures — zero external assets)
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

Controls (v2 free tap-to-walk):

- **Tap the ground** to walk there (a gold click-ring marks the spot). Taps in the river / lava or inside buildings snap
  to the nearest walkable edge, and the player automatically routes over the bridge to reach the far bank.
- **Tap a monster** (or a quick-target button) to walk up and fight it.
- **Tap a tree, ore rock or fishing spot** to stop fighting, walk over and start Woodcutting / Mining / Fishing.
- **Drag** horizontally to orbit the camera (it smoothly follows the player); ↻ resets it. Vertical swipes scroll the
  page and never count as taps (2D `Math.hypot > 8px` drag threshold).
- **Tap an item** in Bag & Bank (inventory or bank) or in Gear & Shop → Sell items to open its action sheet, pinned just
  above the bottom tab bar: **Equip** (disabled with the level it needs), Eat, Deposit 1 / All, Drop, Withdraw 1 / 5 / All,
  Sell 1 / All. Close it with ✕, by tapping the item again, or by tapping elsewhere. Pickaxes have no equip slot — the best
  one you own is used automatically when mining. Tap a worn item on Gear & Shop to unequip it.
- **Walk through an archway** or tap its label to follow the road into the next region. In 2D, tap a gate button.
- **Teleport / Map** opens Lodestone Fast Travel. Choose Home Teleport to reach Banker Maren at Oakvale Farm Bank,
  even when you're already on the farm. The listed combat levels are recommendations.
- **Tap an NPC** (Elder Rowan, Blacksmith Borin, Banker Maren, Archmage Lyra, Warden Kael) to walk over and open their
  dialogue sheet: accept / turn in quests, or jump to the shop (Borin) / bank (Maren). A gold **!** floats over NPCs with
  a new quest, a bright gold **?** when one is ready to turn in, a silver **?** while it is in progress.
- **Spells** (World tab): one tap casts Arcane Bolt, Fireball, Frost Blast, Lightning Bolt or Arcane Nova at your target —
  or, if you're idle, at the selected / first monster in the zone. Each shows its Mana cost and Magic level lock, with a
  shared 1.4 s cooldown sweep. The blue Mana bar sits under HP in the top bar and in the World tab.
- The **quest tracker** above the viewport shows your active quest's progress (or `Quests (X/9 QP)`); tap it for the
  Quest Journal.
- Toggle **3D/2D** in the top bar — 2D mode (also used automatically if WebGL is unavailable) shows the same monsters,
  trees, rocks and fishing spots as tappable cards.

New adventurers start with **500 GP** — enough for a Bronze (120 gp) or Iron (350 gp) pickaxe from the General Store.

## What's new in v5 (5.0.0)

The four regions share one seamless 2×2 overworld. Follow the road east from Oakvale Farm to Goblin Woods,
north to Barrows Crypt and west to Ashen Peak. A ridge separates the Peak from the Farm. Sky, sunlight and
fog blend across borders, and the renderer culls distant chunks. The Party Quest vault remains a separate instance.

A brief banner announces each crossing. The rotating minimap shows nearby terrain across borders and points
toward connected roads with F (Farm), W (Woods), C (Crypt) and P (Peak). Fast travel stops your current
activity and plays a blue ring in 3D and a retro chime with sound enabled. Ground loot keeps its original expiry
when you walk or teleport. The 2D fallback shows only the current region's encounters, resources and piles.

## What's new in v4 (4.0.0)

- **Smithing (11 skills)**: smelt ores into bars at Blacksmith Borin's sculpted **furnace** and forge gear & pickaxes at
  his **anvil** (Oakvale Farm). Tap either in 3D (or its button in 2D) to walk over and open **Skills ▸ Smithing**:
  *Smelt Ores → Bars* (ores needed / owned, level, XP) and *Forge Gear* (Bronze → Rune tier filter, bar cost, stat preview).
- **Ranged & the combat triangle**: bows (Shortbow → Magic Bow, Gear & Shop ▸ Bows) draw and loose 3D arrows.
  Melee beats Ranged, Ranged beats Magic, Magic beats Melee — every monster card shows e.g. `Melee · Weak: Magic` and
  ▲ / ◆ / ▼ for your current weapon; the target panel shows Advantage / Neutral / Disadvantage for your weapon and spells.
- **Rare drops & loot**: a 6th **Accessory** slot (Amulet of Power, Ring of Fortune), mining gems and chase drops get a
  tall gold-violet **loot beam** and a *Rare drop!* banner. Toggle **Auto-Loot** in the World tab: off leaves glowing
  loot piles on the ground (rare ones keep their beam) — tap one, or walk onto it, to pick it up.
- **Slayer**: talk to **Master Thorne** for a task ("Slay 8 Lesser Demons"), build a streak for Slayer Points and spend
  them in his reward shop: Slayer Helm (35), Antique XP Lamp (20), Rare Drop Charm (40). The task shows under the quest
  tracker and in the Quest & Slayer Journal.
- **Darker Rune**: high-tier armour is now dark, weathered metal (Rune slate-teal, Adamant forest-slate, Mithril
  steel-blue) with gunmetal trim instead of a bright glow.
- **Minimap**: a live corner map (river, bridge, NPCs, monsters, resources, gates, loot pings, your facing arrow) that
  turns with the camera; ↻ (reset camera) sits just below it.
- **Retro sound**: procedural Web Audio SFX (sword hits, bow twangs, per-spell sounds, skilling clinks, loot & level-up
  fanfares). Toggle **SFX / MUTE** in the top bar; audio starts on your first tap (iOS).

## Game overview

| Feature | Details |
| --- | --- |
| Skills | Attack, Strength, Defence, Hitpoints (starts at 10), Woodcutting, Fishing, Cooking, Mining, Magic, **Smithing**, **Ranged** — classic exponential XP curve, ~3× faster |
| Magic | Mana (10 + 2 × Magic level + staff bonus) regenerates over time. Spells: Arcane Bolt (Lv 1), Fireball (10), Frost Blast (20, chills), Lightning Bolt (30), Arcane Nova (40); each awards Magic + Hitpoints XP. Staves: Apprentice (Magic 1), Elemental (20), Runic (35) add Magic accuracy and Mana |
| Quests | Oakvale Stew, Borin's Forge, Trial of the Elements, Echoes of the Crypt, Bane of the Lesser Demon — 9 Quest Points total |
| Mining | Copper (Lv 1, ~15 gp) · Iron (15, ~35 gp) · Coal (30, ~65 gp) · Mithril (45, ~120 gp) · Adamantite (60, ~230 gp) · Runite (75, ~450 gp). Needs a pickaxe: Bronze 1.15× · Iron 1.30× · Steel 1.50× · Mithril 1.75× · Rune 2.10× swing speed. The best pickaxe you own (bag or bank) whose level you meet is used automatically |
| World | Every zone has a river (water / dark canal / lava) with a plank, stone or basalt bridge, layered swaying trees, metallic ore boulders and rippling fishing spots — all tappable in 3D and 2D |
| Combat | 1.8 s ticks, accuracy vs defence rolls, Accurate / Aggressive / Defensive styles, red & blue hitsplats, XP drops, auto-eat < 40 %, flee, safe respawn |
| Zones | Oakvale Farm → Goblin Woods → Barrows Crypt → Ashen Peak (boss: Emberfang the Wyrm, Lv 45) |
| Items | 28-slot inventory (stackables stack), unlimited bank, 6 equipment slots (incl. Accessory), Bronze → Iron → Steel → Mithril → Adamant → Runite |
| Shop | Oakvale General Store & Smithy: buy pickaxes, gear and food; sell loot and ore at 50 % value |
| Saves | v1 saves migrate automatically (missing `mining` → 0 XP / Lv 1); the server re-sanitizes stored saves at startup so the leaderboard Total Level includes all 8 skills |
| Level 20 boost | One-time, on load: the `daluie` account (any case / surrounding spaces), or any account opened with `?boost=20`, gets every skill raised to at least Lv 20 and full HP; GP, items and gear are untouched. Guarded by `flags.boost20` on the save, so it never re-applies (`src/engine/boost.ts`, `src/lib/enterGame.ts`) |
| Party Quest | 3 stages — Vault Gatekeepers → The War Shaman → King Grimgor. Solo with Sir Alan (tank) & Lyra (healer), or live co-op with up to 4 players via 4-digit room codes |

## Graphics (v3)

- **Spell VFX** (`src/world/spellVfx.ts`): arcane orb with sparks, fireball with fiery burst & rising embers, spinning ice
  shard with a frost ring and icy tint, a jagged multi-segment lightning strike with a scene flash, and golden-violet
  Arcane Nova shockwave rings with a starburst. Shared geometries / materials, scale-based fades, ≤ 6 concurrent
  effects, cleared on zone switch and disposed on unmount; the 2D fallback plays a matching CSS orb / bolt + burst.
- **Hero gear**: helm, platebody (with chest plate & pauldrons), platelegs (knee guards), shield and sword all take
  their tier colour (v4: dark weathered metal with gunmetal trim — no glow). A Magic
  Staff replaces the sword with a sculpted staff and glowing crystal orb, and casting plays a staff-raise animation.
- **Zone gates**: sculpted stone archways (pillars, lintel & keystone, hanging lantern, portal shimmer, wooden
  signpost) with floating HTML labels; only the two pillars cast shadows and they are nav blockers.
- **NPCs**: five sculpted humanoids with distinct outfits & props (sage robe + walking staff, leather apron + hammer &
  anvil, gold-trimmed vest + bank chest, violet robe + pointed hat + glowing staff, dark steel plate + cloak), idle
  breathing, turning to face you, floating nameplates and quest markers. They cast no real shadows (blob shadow only).

## Graphics (v2)

- ACES filmic tone mapping (exposure 1.08), sRGB output, soft PCF shadows from a 1024² sun shadow map (512² and
  pixel ratio ≤ 1.5 on touch / narrow screens) whose tight frustum follows the player (snapped to texels to avoid
  shimmer), hemisphere sky light and per-zone `FogExp2`.
- Mobile-friendly shadow budget: only key foreground objects cast (player, monsters, resource trees / rocks, buildings,
  bridges — ≤ 80 per zone); flowers, tufts, pebbles, reeds and lava cracks are drawn as `InstancedMesh` batches.
- Per-zone sky dome gradients: bright day (Farm), twilight (Woods), moonlit mist (Crypt), volcanic glow (Ashen Peak),
  torchlit vault (Party Quest).
- `src/world/textures.ts` draws tileable grass, dirt/cobble, bark, foliage, mossy stone, water ripples and lava on
  `<canvas>` once, caches them and disposes them with the scene. Water / lava scroll every frame.
- Characters and monsters are sculpted from capsules, spheres, lathes and tapered tubes with smooth shading, with
  idle breathing, walk gait and attack / chop / mine / fish animations.

> Three r18x removed `PCFSoftShadowMap` (it now logs a warning and falls back), so the renderer requests
> `PCFShadowMap`, which is the soft, radius-aware filter in this version.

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
src/world/       Three.js SceneManager, characters (sculpted rigs + animation), props, zones (incl. gate archways),
                 npcs (sculpted NPC rigs), spellVfx (3D spell effects),
                 textures (procedural CanvasTextures), navigation (pure tap-to-walk pathing), fx overlay
src/components/  React UI (HUD, tabs, viewports, login, settings, NPC dialogue sheet, spell bar, quest journal)
src/game/        useGameState: wires timers/ticks to the engine
src/lib/         storage (local accounts, export/import), API client
server/          Express + SQLite + WebSocket backend
tests/           vitest suites
public/          PWA manifest, service worker, icons
```

### Biome soundtrack

The BGM button and Settings control music independently of SFX. After a tap, Oakvale synthesizes four original biome loops and a Party Quest battle theme entirely offline. `src/lib/music.ts` shares the iOS audio context in `src/lib/sound.ts`, crossfades over 1.5 seconds and stops scheduling while hidden.
