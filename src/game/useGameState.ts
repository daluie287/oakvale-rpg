/**
 * The top-level game controller hook: owns the Player, the current activity
 * (combat or skilling), toasts, chat messages and floating fx.
 * All rules live in src/engine — this file only wires timers to them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  combatTick, eatAt, flee as engineFlee, startEncounter, STYLE_INFO, TICK_MS, type CombatEvent, type Encounter,
} from '../engine/combat.ts';
import { pickupLoot } from '../engine/economy.ts';
import { getItem, TIER_INFO, type TierId } from '../engine/items.ts';
import { getMonster, ZONE_MAP, type ZoneId } from '../engine/monsters.ts';
import { level, maxHp, type Player } from '../engine/player.ts';
import { assignSlayerTask, buySlayerReward } from '../engine/slayer.ts';
import { canForge, canSmelt, forgeOnce, FORGE_MAP, smeltOnce, SMELT_MAP } from '../engine/smithing.ts';
import { bestPickaxe, cook, gather, GATHER_NODES, isGatherNode, pickaxeHint, RECIPE_MAP, skillTickMs } from '../engine/skilling.ts';
import { canCastSpell, castEncounterSpell, regenMana, SPELL_MAP, type SpellId } from '../engine/magic.ts';
import {
  acceptQuest as startQuest, turnInQuest as finishQuest, isQuestReadyToTurnIn,
  QUESTS, recordQuestEvent, type QuestId,
} from '../engine/quests.ts';
import { SKILLS, SKILL_NAMES, SKILL_SHORT, type SkillId } from '../engine/xp.ts';
import { makeFx, type ArrowVfx, type FxEvent, type LootBeamVfx, type SpellVfx } from '../world/fx.ts';
import { PLAYER_KEY } from '../world/constants.ts';
import type { GearTints } from '../world/characters.ts';
import {
  BOSS_SLOT, getGateSpawnPoint, getZoneGates, MONSTER_SLOTS, ZONE_NPCS, type NpcId, type Vec2, findResource, resourcesFor,
} from '../world/navigation.ts';
import { LODESTONES, LODESTONE_NAMES, localToWorld } from '../world/overworld.ts';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'good' | 'bad' | 'loot';
}

export interface LevelUp {
  id: number;
  skill: SkillId;
  level: number;
}

export interface Spawn {
  key: string;
  monsterId: string;
  hp: number;
  dead: boolean;
  respawnAt: number;
}

export type Activity =
  | { type: 'idle' }
  | { type: 'combat' }
  /** `spot` = the world resource key (`res:<zone>:<node>`) the player works at, if any. */
  | { type: 'gather'; nodeId: string; spot?: string }
  | { type: 'cook'; rawId: string }
  /** Smithing at the furnace (`smelt`, recipe = bar id) or anvil (`forge`, recipe = product id). */
  | { type: 'smith'; mode: 'smelt' | 'forge'; recipeId: string };

/** A pile of drops left on the ground (auto-loot off). Walk over / tap to pick it up. */
export interface GroundLoot {
  /** Anchor / picking key: `loot:<n>`. */
  key: string;
  /** Region the pile lies in. */
  zone: ZoneId;
  /** v5: full overworld (world) coordinates — piles stay put while you walk across borders. */
  pos: Vec2;
  items: { id: string; qty: number }[];
  /** Contains a chase drop (gets a loot beam). */
  rare: boolean;
  /** Date.now() after which the pile disappears. */
  expiresAt: number;
}

/** Ground piles vanish after this long. */
export const GROUND_LOOT_MS = 120_000;
export const MAX_GROUND_LOOT = 24;
export const isLootKey = (key: string) => key.startsWith('loot:');

export const RESPAWN_MS = 4000;
/**
 * Safety cap while the 3D scene is mounted & visible: we normally wait for its real arrival report
 * (cross-river walks take ~7–9 s), this only guards against a scene that silently stops reporting.
 */
export const APPROACH_TIMEOUT_MS = 18000;
/** Cross-region resource walks may take 25 seconds. Cancel stalled walks instead of gathering remotely. */
const RESOURCE_APPROACH_TIMEOUT_MS = 60_000;
/** Shared cooldown between combat spells. */
export const SPELL_COOLDOWN_MS = 1400;
/** First swing lands this long after arriving next to a monster. */
const FIRST_SWING_MS = 350;

/** Which animation the 3D player plays for a gathering skill. */
export function gatherAction(nodeId: string): 'chop' | 'mine' | 'fish' {
  const skill = GATHER_NODES[nodeId]?.skill;
  return skill === 'mining' ? 'mine' : skill === 'fishing' ? 'fish' : 'chop';
}
const MAX_FX = 60;
const MAX_MSGS = 40;

let uid = 1;

function reviveIfDue(s: Spawn, now: number): Spawn {
  return s.dead && now >= s.respawnAt
    ? { ...s, dead: false, hp: getMonster(s.monsterId).hp, respawnAt: 0 }
    : s;
}

function spawnsFor(zone: ZoneId): Spawn[] {
  const z = ZONE_MAP[zone];
  return z.monsters.map((id, i) => ({ key: `${zone}-${i}-${id}`, monsterId: id, hp: getMonster(id).hp, dead: false, respawnAt: 0 }));
}

/** Where a spawn stands in the world (same slot assignment as SceneManager: bosses centre, others in order). */
export function spawnPosition(zone: ZoneId, key: string): Vec2 {
  let mi = 0;
  for (const s of spawnsFor(zone)) {
    const slot = getMonster(s.monsterId).boss ? BOSS_SLOT : MONSTER_SLOTS[mi++ % MONSTER_SLOTS.length];
    if (s.key === key) return { x: slot[0], z: slot[1] };
  }
  return { x: 0, z: 0 };
}

/** A spawn's overworld (world) position. */
export function spawnWorldPosition(zone: ZoneId, key: string): Vec2 {
  return localToWorld(zone, spawnPosition(zone, key));
}

/** Floating "Entering <Region>" banner. */
export interface RegionBanner {
  id: number;
  zone: ZoneId;
  text: string;
}
/** How long the region banner stays up. */
export const REGION_BANNER_MS = 2800;

/** A pending 3D fast travel / Home Teleport (consumed once by the viewport, keyed by id). */
export interface TeleportRequest {
  id: number;
  zone: ZoneId;
  to: Vec2;
}

export function gearTints(p: Player): GearTints {
  const t = (slot: keyof Player['equipment']) => {
    const id = p.equipment[slot];
    return id ? (getItem(id).tier as TierId | undefined) : undefined;
  };
  const tints: GearTints = { weapon: t('weapon'), shield: t('shield'), helm: t('helm'), body: t('body'), legs: t('legs'), pickaxe: bestPickaxe(p)?.tier };
  const weapon = p.equipment.weapon ? getItem(p.equipment.weapon) : null;
  if (weapon?.icon === 'staff') tints.staff = weapon.glow ?? weapon.color;
  else if (weapon?.weaponStyle === 'ranged') {
    tints.bow = weapon.color;
    if (weapon.id === 'magic_bow') tints.bowGlow = '#6fe3ff';
  }
  return tints;
}

export function tierColor(t?: TierId) {
  return t ? TIER_INFO[t].color : undefined;
}

export function useGameState(initial: Player, onChange: (p: Player) => void) {
  const [player, setPlayerState] = useState<Player>(initial);
  const playerRef = useRef(player);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [levelUp, setLevelUp] = useState<LevelUp | null>(null);
  const [messages, setMessages] = useState<{ id: number; text: string; color?: string }[]>([
    { id: 0, text: 'Welcome to Oakvale.', color: '#d4a843' },
  ]);
  const [fx, setFx] = useState<FxEvent[]>([]);
  const [zone, setZoneState] = useState<ZoneId>('farm');
  const [spawnGateId, setSpawnGateId] = useState<string | null>(null);
  const [regionBanner, setRegionBanner] = useState<RegionBanner | null>(null);
  const [teleport, setTeleport] = useState<TeleportRequest | null>(null);
  /** The hero's last known overworld position (kept across viewport remounts / the PQ vault). */
  const worldPosRef = useRef<Vec2 | null>(null);
  const [activeNpcId, setActiveNpcId] = useState<NpcId | null>(null);
  const [spellVfx, setSpellVfx] = useState<SpellVfx | null>(null);
  const [arrowVfx, setArrowVfx] = useState<ArrowVfx | null>(null);
  const [lootBeamVfx, setLootBeamVfx] = useState<LootBeamVfx | null>(null);
  const [groundLoot, setGroundLootState] = useState<GroundLoot[]>([]);
  const groundLootRef = useRef<GroundLoot[]>([]);
  /** `performance.now()` timestamp when the shared spell cooldown ends (0 = never cast). */
  const [spellCooldownUntil, setSpellCooldownUntil] = useState(0);
  const nextSpell = useRef(0);
  const [spawns, setSpawns] = useState<Spawn[]>(() => spawnsFor('farm'));
  const spawnsRef = useRef(spawns);
  const [targetKey, setTargetKey] = useState<string | null>(null);
  const targetRef = useRef<string | null>(null);
  const encRef = useRef<Encounter | null>(null);
  const [activity, setActivityState] = useState<Activity>({ type: 'idle' });
  const activityRef = useRef<Activity>(activity);
  const lastTickRef = useRef(0);
  /** Pending walk-up (3D): ticks wait until the scene reports arrival or the deadline passes. */
  const approachRef = useRef<{ key: string; deadline: number } | null>(null);
  /** True while a 3D world viewport is mounted and visible (it walks the player and reports arrival). */
  const sceneActiveRef = useRef(false);
  const zoneRef = useRef<ZoneId>('farm');
  const [progress, setProgress] = useState(0);
  const [autoFight, setAutoFightState] = useState(true);
  const autoFightRef = useRef(autoFight);
  autoFightRef.current = autoFight;

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = uid++;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2600);
  }, []);

  const setPlayer = useCallback(
    (next: Player | ((p: Player) => Player)) => {
      const value = typeof next === 'function' ? next(playerRef.current) : next;
      if (value === playerRef.current) return;
      const before = playerRef.current;
      if (value.quests !== before.quests) {
        for (const q of QUESTS) {
          if (isQuestReadyToTurnIn(value, q.id) && !isQuestReadyToTurnIn(before, q.id)) {
            toast(q.name + ' is ready to turn in!', 'good');
          }
        }
      }
      const stamped = { ...value, updatedAt: Date.now() };
      playerRef.current = stamped;
      setPlayerState(stamped);
      onChange(stamped);
    },
    [onChange, toast],
  );

  const message = useCallback((text: string, color?: string) => {
    setMessages((m) => [...m.slice(-(MAX_MSGS - 1)), { id: uid++, text, color }]);
  }, []);

  const pushFx = useCallback((events: FxEvent[]) => {
    if (!events.length) return;
    setFx((f) => [...f, ...events].slice(-MAX_FX));
  }, []);

  const celebrate = useCallback(
    (skill: SkillId, level: number) => {
      setLevelUp({ id: uid++, skill, level });
      message(`Congratulations, you just advanced a ${SKILL_NAMES[skill]} level. You are now level ${level}.`, '#d4a843');
      if (navigator.vibrate) navigator.vibrate([30, 40, 60]);
    },
    [message],
  );

  useEffect(() => {
    if (!levelUp) return;
    const t = setTimeout(() => setLevelUp(null), 3200);
    return () => clearTimeout(t);
  }, [levelUp]);

  const setActivity = useCallback((a: Activity) => {
    activityRef.current = a;
    setActivityState(a);
    lastTickRef.current = performance.now();
    // Any activity replacement drops a pending walk-up; callers that walk register a new one after.
    approachRef.current = null;
    setProgress(0);
  }, []);

  /**
   * Ticks for `key` wait until arrive(key) — only while a 3D scene is walking the player there.
   * Without one (2D / hidden / unmounted) there is no walk to wait for, so nothing is registered.
   */
  const approach = useCallback((key: string) => {
    const timeout = key.startsWith('res:') ? RESOURCE_APPROACH_TIMEOUT_MS : APPROACH_TIMEOUT_MS;
    approachRef.current = sceneActiveRef.current ? { key, deadline: performance.now() + timeout } : null;
  }, []);

  /** The 3D viewport reports whether it is mounted & visible (see WorldViewport3D). */
  const setSceneActive = useCallback((active: boolean) => {
    sceneActiveRef.current = active;
  }, []);

  const updateGroundLoot = useCallback((fn: (g: GroundLoot[]) => GroundLoot[]) => {
    const next = fn(groundLootRef.current);
    if (next === groundLootRef.current) return;
    groundLootRef.current = next;
    setGroundLootState(next);
  }, []);

  const updateSpawns = useCallback((fn: (s: Spawn[]) => Spawn[]) => {
    spawnsRef.current = fn(spawnsRef.current);
    setSpawns(spawnsRef.current);
  }, []);

  // ------------------------------------------------------------ combat

  const stopCombat = useCallback(() => {
    encRef.current = null;
    targetRef.current = null;
    setTargetKey(null);
    if (activityRef.current.type === 'combat') setActivity({ type: 'idle' });
  }, [setActivity]);

  const openNpc = useCallback((id: NpcId) => {
    // In the 3D overworld the scene only reports NPCs the hero actually walked up to (any region).
    if (sceneActiveRef.current || ZONE_NPCS[zoneRef.current].some(n => n.npcId === id)) setActiveNpcId(id);
  }, []);
  const closeNpc = useCallback(() => setActiveNpcId(null), []);

  const acceptQuest = useCallback((id: QuestId) => {
    const result = startQuest(playerRef.current, id);
    setPlayer(result.player);
    toast(result.message, result.ok ? 'good' : 'bad');
  }, [setPlayer, toast]);

  const turnInQuest = useCallback((id: QuestId) => {
    const before = playerRef.current;
    const result = finishQuest(before, id);
    setPlayer(result.player);
    toast(result.message, result.ok ? 'good' : 'bad');
    for (const skill of SKILLS) {
      const after = level(result.player, skill);
      if (after > level(before, skill)) celebrate(skill, after);
    }
  }, [setPlayer, toast, celebrate]);

  const regionSpawns = useRef(new Map<ZoneId, Spawn[]>());
  const activateRegion = useCallback((z: ZoneId) => {
    regionSpawns.current.set(zoneRef.current, spawnsRef.current);
    zoneRef.current = z;
    setZoneState(z);
    const now = Date.now();
    const restored = regionSpawns.current.get(z)?.map(s => reviveIfDue(s, now)) ?? spawnsFor(z);
    spawnsRef.current = restored;
    setSpawns(restored);
  }, []);

  const enterZone = useCallback(
    (z: ZoneId, entrance: string | null) => {
      // Re-selecting the zone you're already in is a no-op (it must not wipe ground loot or the fight).
      if (z === zoneRef.current) return;
      stopCombat();
      setActivity({ type: 'idle' });
      closeNpc();
      setSpellVfx(null);
      setArrowVfx(null);
      setLootBeamVfx(null);
      updateGroundLoot(() => []);
      setSpawnGateId(entrance);
      setPlayer(p => recordQuestEvent(p, { kind: 'visit', zone: z, viaGate: entrance !== null }));
      activateRegion(z);
      message(`You travel to ${ZONE_MAP[z].name}.`);
    },
    [activateRegion, stopCombat, message, setActivity, closeNpc, setPlayer, updateGroundLoot],
  );

  const setZone = useCallback((z: ZoneId) => enterZone(z, null), [enterZone]);

  useEffect(() => {
    if (!regionBanner) return;
    const t = setTimeout(() => setRegionBanner(null), REGION_BANNER_MS);
    return () => clearTimeout(t);
  }, [regionBanner]);

  const announce = useCallback((z: ZoneId) => setRegionBanner({ id: uid++, zone: z, text: `Entering ${ZONE_MAP[z].name}` }), []);

  /**
   * v5 seamless overworld: the 3D scene reports the hero walked across a region border. The scene keeps
   * running — no reload, no teleport, ground loot stays — we just switch the active region (its monsters),
   * drop a fight against the old region's monsters, record the visit for quests and show the banner.
   */
  const regionChange = useCallback((z: ZoneId) => {
    if (z === zoneRef.current) return;
    stopCombat();
    setSpellVfx(null);
    setArrowVfx(null);
    setSpawnGateId(null);
    setPlayer(p => recordQuestEvent(p, { kind: 'visit', zone: z, viaGate: true }));
    activateRegion(z);
    message(`You enter ${ZONE_MAP[z].name}.`);
    announce(z);
  }, [stopCombat, setPlayer, activateRegion, message, announce]);

  /**
   * Fast Travel / Home Teleport to a region's lodestone: stops fighting / skilling, moves the hero there
   * (3D: blue teleport ring + SFX), switches the active region and records the visit. Ground loot stays.
   */
  const relocate = useCallback((z: ZoneId, reason: 'teleport' | 'respawn') => {
    stopCombat();
    setActivity({ type: 'idle' });
    closeNpc();
    setSpellVfx(null);
    setArrowVfx(null);
    setSpawnGateId(null);
    const changed = z !== zoneRef.current;
    if (changed) setPlayer(p => recordQuestEvent(p, { kind: 'visit', zone: z, viaGate: false }));
    if (changed) activateRegion(z);
    const to = { ...LODESTONES[z] };
    worldPosRef.current = to;
    setTeleport({ id: uid++, zone: z, to });
    if (reason === 'teleport') {
      pushFx([makeFx('teleport', PLAYER_KEY)]);
      message(`You teleport to the ${LODESTONE_NAMES[z]} in ${ZONE_MAP[z].name}.`, '#7ad8ff');
    }
    if (changed) announce(z);
  }, [stopCombat, setActivity, closeNpc, setPlayer, activateRegion, pushFx, message, announce]);

  const fastTravel = useCallback((z: ZoneId) => relocate(z, 'teleport'), [relocate]);

  /** The 3D viewport remembers where the hero stood (restored when it remounts). */
  const rememberWorldPos = useCallback((p: Vec2 | null) => {
    worldPosRef.current = p ? { x: p.x, z: p.z } : null;
  }, []);
  const getWorldPos = useCallback(() => worldPosRef.current, []);
  const travelThroughGate = useCallback((id: string) => {
    const gate = getZoneGates(zoneRef.current).find(g => g.id === id);
    if (!gate) return;
    const spawn = getGateSpawnPoint(gate.targetZone, gate.spawnGateId);
    rememberWorldPos(spawn ? localToWorld(gate.targetZone, spawn) : null);
    setActivity({ type: 'idle' });
    closeNpc();
    regionChange(gate.targetZone);
    setSpawnGateId(gate.spawnGateId);
  }, [rememberWorldPos, setActivity, closeNpc, regionChange]);

  /**
   * Attack a monster. With `walk` (3D world), the first swing waits until the scene reports
   * the player has walked up to it (see arrive), so crossing the river never starts a fight from afar.
   */
  const target = useCallback(
    (key: string, opts: { walk?: boolean } = {}) => {
      const sp = spawnsRef.current.find((s) => s.key === key);
      if (!sp || sp.dead) return;
      if (playerRef.current.hp <= 0) return;
      const switching = targetRef.current !== key;
      targetRef.current = key;
      setTargetKey(key);
      const enc = !switching && encRef.current ? encRef.current : startEncounter(sp.monsterId);
      enc.monsterHp = sp.hp;
      encRef.current = enc;
      if (activityRef.current.type !== 'combat') {
        setActivity({ type: 'combat' });
        // Short walk-up before the first swing.
        lastTickRef.current = performance.now() - TICK_MS + 650;
      }
      if (opts.walk && switching) approach(key);
      else if (!opts.walk) approachRef.current = null;
    },
    [setActivity, approach],
  );

  const flee = useCallback(() => {
    if (encRef.current) {
      encRef.current = engineFlee(encRef.current);
      message('You flee from combat.');
    }
    stopCombat();
  }, [stopCombat, message]);

  const handleCombatEvents = useCallback(
    (events: CombatEvent[], monsterKey: string) => {
      const out: FxEvent[] = [];
      const xpBySkill = new Map<SkillId, number>();
      for (const ev of events) {
        switch (ev.kind) {
          case 'hit':
            if (ev.target === 'monster') {
              if (ev.style === 'ranged') {
                const fx = makeFx('arrow', PLAYER_KEY);
                const arrow: ArrowVfx = { id: fx.id, from: PLAYER_KEY, targetKey: monsterKey, damage: ev.amount, hit: ev.amount > 0, relation: ev.relation };
                setArrowVfx(arrow);
                out.push({ ...fx, arrowVfx: arrow });
              }
              out.push(makeFx('swing', PLAYER_KEY));
              out.push(makeFx(ev.amount > 0 ? 'hit' : 'miss', monsterKey, String(ev.amount)));
              if (ev.amount > 0) out.push(makeFx('hurt', monsterKey));
            } else {
              out.push(makeFx('swing', monsterKey));
              out.push(makeFx(ev.amount > 0 ? 'hit' : 'miss', PLAYER_KEY, String(ev.amount)));
              if (ev.amount > 0) out.push(makeFx('hurt', PLAYER_KEY));
            }
            break;
          case 'xp':
            xpBySkill.set(ev.skill, (xpBySkill.get(ev.skill) ?? 0) + ev.amount);
            break;
          case 'heal':
            out.push(makeFx('heal', PLAYER_KEY, String(ev.amount)));
            message(`You eat the ${getItem(ev.item).name}. It heals some health.`);
            break;
          case 'levelup':
            celebrate(ev.skill, ev.level);
            break;
          case 'kill':
            out.push(makeFx('death', monsterKey));
            message(`You have defeated the ${getMonster(ev.monsterId).name}!`, '#9fe0a0');
            break;
          case 'loot': {
            const parts = ev.items.map((i) => `${i.qty > 1 ? `${i.qty} \u00d7 ` : ''}${getItem(i.id).name}`);
            if (ev.gp > 0) parts.unshift(`${ev.gp} gp`);
            if (parts.length) toast(`Loot: ${parts.join(', ')}`, 'loot');
            if (ev.lost.length) toast('Inventory full! The rest of the loot dropped to the ground.', 'bad');
            let pileKey: string | null = null;
            if (ev.ground?.length) {
              // Auto-loot off (or a full bag): leave a pile where the monster fell.
              const ground = ev.ground;
              const pile: GroundLoot = {
                key: `loot:${uid++}`, zone: zoneRef.current, pos: spawnWorldPosition(zoneRef.current, monsterKey),
                items: ground, rare: ground.some((i) => getItem(i.id).rare), expiresAt: Date.now() + GROUND_LOOT_MS,
              };
              pileKey = pile.key;
              updateGroundLoot((g) => [...g, pile].slice(-MAX_GROUND_LOOT));
              message(`Your loot drops to the ground: ${ground.map((i) => getItem(i.id).name).join(', ')}.`);
            }
            for (const id of ev.rare ?? []) {
              // The beam marks where the drop actually is: on its pile if it fell to the ground.
              const anchor = pileKey && ev.ground?.some((i) => i.id === id) ? pileKey : monsterKey;
              const fx = makeFx('lootBeam', anchor);
              const beam: LootBeamVfx = { id: fx.id, anchor, itemId: id, rare: true };
              setLootBeamVfx(beam);
              out.push({ ...fx, lootBeam: beam });
              toast(`Rare drop: ${getItem(id).name}!`, 'good');
              message(`Rare drop! ${getItem(id).name}.`, '#d4a843');
            }
            break;
          }
          case 'slayer': {
            const name = getMonster(ev.monsterId).name;
            if (ev.completed) {
              toast(`Slayer task complete! +${ev.points} Slayer Points, ${ev.gp} gp`, 'good');
              message(`You have completed your Slayer task of ${ev.target} ${name}. Return to Master Thorne for another.`, '#d4a843');
            } else {
              message(`Slayer task: ${ev.killed} / ${ev.target} ${name}.`, '#c8a0a0');
            }
            break;
          }
          case 'death':
            out.push(makeFx('death', PLAYER_KEY));
            toast('Oh dear, you are dead! You respawn in Oakvale Village.', 'bad');
            break;
          case 'log':
            message(ev.text, '#e07060');
            break;
        }
      }
      for (const [skill, amt] of xpBySkill) out.push(makeFx('xp', PLAYER_KEY, `+${Math.round(amt * 10) / 10} ${SKILL_SHORT[skill]}`));
      pushFx(out);
    },
    [celebrate, message, pushFx, toast, updateGroundLoot],
  );

  const applyCombat = useCallback((res: ReturnType<typeof combatTick>, key: string) => {
    encRef.current = res.encounter;
    setPlayer(res.player);
    updateSpawns((list) =>
      list.map((s) =>
        s.key === key
          ? { ...s, hp: res.encounter.monsterHp, dead: res.encounter.status === 'won', respawnAt: res.encounter.status === 'won' ? Date.now() + RESPAWN_MS : 0 }
          : s,
      ),
    );
    handleCombatEvents(res.events, key);
    if (res.encounter.status === 'won') {
      encRef.current = null;
      if (!autoFightRef.current) stopCombat();
    } else if (res.encounter.status === 'lost') {
      stopCombat();
      setTimeout(() => pushFx([makeFx('revive', PLAYER_KEY)]), 1500);
      // Respawn at home in Oakvale (beside the bank) — the overworld stays as it was.
      relocate('farm', 'respawn');
    }
  }, [handleCombatEvents, setPlayer, stopCombat, updateSpawns, pushFx, relocate]);

  const doCombatTick = useCallback(() => {
    const enc = encRef.current;
    const key = targetRef.current;
    if (!enc || !key) return;
    const res = combatTick(playerRef.current, enc, Math.random);
    applyCombat({ ...res, player: regenMana(res.player, true) }, key);
  }, [applyCombat]);

  /**
   * Cast a combat spell at the current target. With `autoTarget` (the one-tap spell bar), an idle
   * hero first targets the selected monster if it is alive, else the first live monster in the zone.
   */
  const castCombatSpell = useCallback((spellId: SpellId, opts: { autoTarget?: boolean } = {}) => {
    // Validate everything that can reject the cast *before* auto-targeting: a rejected cast must
    // never cancel gathering/cooking or start a fight with a new monster.
    const now = performance.now();
    if (now < nextSpell.current) return toast('Spells are cooling down.');
    if (!canCastSpell(playerRef.current, spellId)) return toast('You need more mana or a higher Magic level.', 'bad');
    if (approachRef.current) return toast('Move closer to cast spells!');
    if (opts.autoTarget && (!encRef.current || !targetRef.current)) {
      const alive = spawnsRef.current.filter((s) => !s.dead);
      const pick = alive.find((s) => s.key === targetRef.current) ?? alive[0];
      if (pick && playerRef.current.hp > 0) target(pick.key);
    }
    const enc = encRef.current;
    const key = targetRef.current;
    if (!enc || !key) return toast(opts.autoTarget ? 'No monsters to target here.' : 'Target a monster to cast spells!');
    const result = castEncounterSpell(playerRef.current, enc, spellId, Math.random);
    if (!result.ok) return toast('You need more mana or a higher Magic level.', 'bad');
    nextSpell.current = now + SPELL_COOLDOWN_MS;
    setSpellCooldownUntil(nextSpell.current);
    const fx = makeFx('text', key, SPELL_MAP[spellId].name);
    const spellVfx = { id: fx.id, spellId, monsterId: enc.monsterId, targetKey: key, damage: result.damage, hit: result.hit };
    setSpellVfx(spellVfx);
    pushFx([{ ...fx, spellVfx }]);
    applyCombat(result, key);
  }, [applyCombat, toast, pushFx, target]);

  const eat = useCallback(
    (slot: number) => {
      const p = playerRef.current;
      if (p.hp >= maxHp(p)) {
        toast('You are already at full health.');
        return;
      }
      const r = eatAt(p, slot);
      if (!r.item) return;
      setPlayer(r.player);
      pushFx([makeFx('heal', PLAYER_KEY, String(r.healed))]);
      message(`You eat the ${getItem(r.item).name}.`);
    },
    [setPlayer, pushFx, message, toast],
  );

  // ------------------------------------------------------------ skilling

  const doSkillTick = useCallback(() => {
    const a = activityRef.current;
    const p = playerRef.current;
    let res;
    if (a.type === 'smith') {
      const r = a.mode === 'smelt' ? smeltOnce(p, a.recipeId) : forgeOnce(p, a.recipeId);
      if (!r.ok) {
        message(r.message, '#e07060');
        toast(r.message, 'bad');
        setActivity({ type: 'idle' });
        return;
      }
      setPlayer(r.player);
      pushFx([makeFx('xp', PLAYER_KEY, `+${r.xp} ${SKILL_SHORT.smithing}`), makeFx('loot', PLAYER_KEY, `+1 ${getItem(r.product!).name}`)]);
      message(r.message);
      if (r.levelUp) celebrate(r.levelUp.skill, r.levelUp.level);
      // Stop cleanly once the next one can't be made (out of ore / bars).
      const next = a.mode === 'smelt' ? canSmelt(r.player, a.recipeId) : canForge(r.player, a.recipeId);
      if (!next.ok) {
        message(next.reason ?? 'You stop smithing.', '#a89a84');
        setActivity({ type: 'idle' });
      }
      return;
    }
    if (a.type === 'gather') res = gather(p, a.nodeId, Math.random);
    else if (a.type === 'cook') res = cook(p, a.rawId, Math.random);
    else return;
    setPlayer(res.player);
    if (res.success && res.xp) {
      const skill: SkillId = a.type === 'cook' ? 'cooking' : GATHER_NODES[a.nodeId].skill;
      const out = [makeFx('xp', PLAYER_KEY, `+${res.xp} ${SKILL_SHORT[skill]}`)];
      if (a.type === 'gather') {
        out.push(makeFx('loot', PLAYER_KEY, `+1 ${getItem(GATHER_NODES[a.nodeId].product).name}`));
        if (a.spot) out.push(makeFx('node', a.spot));
        if (res.gem) {
          const anchor = a.spot ?? PLAYER_KEY;
          const fx = makeFx('lootBeam', anchor);
          const beam: LootBeamVfx = { id: fx.id, anchor, itemId: res.gem, rare: true };
          setLootBeamVfx(beam);
          out.push({ ...fx, lootBeam: beam }, makeFx('loot', PLAYER_KEY, `+1 ${getItem(res.gem).name}`));
          toast(`You found an ${getItem(res.gem).name}!`, 'good');
        }
      }
      pushFx(out);
    } else if (a.type === 'gather' && a.spot && res.ok) {
      pushFx([makeFx('node', a.spot)]);
    }
    if (res.success || res.stop || a.type === 'cook') message(res.message, res.success ? undefined : res.stop ? '#e07060' : '#a89a84');
    if (res.levelUp) celebrate(res.levelUp.skill, res.levelUp.level);
    if (res.stop) {
      toast(res.message, 'bad');
      setActivity({ type: 'idle' });
    }
  }, [setPlayer, pushFx, message, celebrate, toast, setActivity]);

  /**
   * Start gathering. `spot` pins the world node to stand at (defaults to a matching node in the
   * current zone, purely visual); `walk` makes the first attempt wait for the 3D walk-up.
   */
  const startGather = useCallback(
    (nodeId: string, opts: { spot?: string; walk?: boolean } = {}) => {
      if (!isGatherNode(nodeId)) return;
      const node = GATHER_NODES[nodeId];
      stopCombat();
      const spot = opts.spot ?? resourcesFor(zoneRef.current).find((r) => r.nodeId === nodeId)?.key;
      setActivity({ type: 'gather', nodeId, spot });
      if (opts.walk && spot) approach(spot);
      message(
        node.skill === 'woodcutting'
          ? `You begin chopping the ${node.name}.`
          : node.skill === 'mining'
            ? `You start mining the ${node.name.toLowerCase()} with your ${bestPickaxe(playerRef.current)?.name.toLowerCase() ?? 'bare hands'}.`
            : `You start fishing for ${node.name}.`,
      );
    },
    [setActivity, stopCombat, message, approach],
  );

  /** Tap on a tree / ore rock / fishing spot in the world: stop fighting, walk over, start skilling. */
  const tapResource = useCallback(
    (key: string) => {
      const r = findResource(key);
      // 3D overworld: every resource on the continent is tappable (the hero walks there across borders).
      if (!r || (!sceneActiveRef.current && !key.startsWith(`res:${zoneRef.current}:`))) return;
      const a = activityRef.current;
      if (a.type === 'gather' && a.spot === key) return; // already working it
      const node = GATHER_NODES[r.nodeId];
      const p = playerRef.current;
      if (level(p, node.skill) < node.level) {
        const msg = `You need ${SKILL_NAMES[node.skill]} level ${node.level} to ${node.skill === 'mining' ? 'mine' : node.skill === 'fishing' ? 'fish' : 'cut'} this.`;
        toast(msg, 'bad');
        message(msg, '#e07060');
        return;
      }
      if (node.skill === 'mining' && !bestPickaxe(p)) {
        const msg = `You need a pickaxe to mine this rock. ${pickaxeHint(p)}`;
        toast(msg, 'bad');
        message(msg, '#e07060');
        return;
      }
      startGather(r.nodeId, { spot: key, walk: true });
    },
    [startGather, toast, message],
  );

  /** Free tap-to-walk on the ground: cleanly drops whatever the player was doing. */
  const walkTo = useCallback(() => {
    const a = activityRef.current;
    approachRef.current = null;
    if (a.type === 'combat') {
      if (encRef.current) message('You walk away from the fight.');
      stopCombat();
    } else if (a.type !== 'idle') setActivity({ type: 'idle' });
  }, [stopCombat, setActivity, message]);

  /** Start smelting bars (one per tick until out of ore). */
  const smelt = useCallback(
    (barId: string) => {
      if (!Object.hasOwn(SMELT_MAP, barId)) return;
      const c = canSmelt(playerRef.current, barId);
      if (!c.ok) {
        toast(c.reason ?? 'You can\u2019t smelt that.', 'bad');
        return;
      }
      stopCombat();
      setActivity({ type: 'smith', mode: 'smelt', recipeId: barId });
      message(`You place the ore into the furnace to make ${getItem(barId).name.toLowerCase()}s.`);
    },
    [setActivity, stopCombat, toast, message],
  );

  /** Start forging an item from bars (one per tick until out of bars). */
  const forge = useCallback(
    (recipeId: string) => {
      if (!Object.hasOwn(FORGE_MAP, recipeId)) return;
      const c = canForge(playerRef.current, recipeId);
      if (!c.ok) {
        toast(c.reason ?? 'You can\u2019t forge that.', 'bad');
        return;
      }
      stopCombat();
      setActivity({ type: 'smith', mode: 'forge', recipeId });
      message(`You start hammering at the anvil.`);
    },
    [setActivity, stopCombat, toast, message],
  );

  /** Ask Master Thorne for a Slayer task. */
  const takeSlayerTask = useCallback(() => {
    const r = assignSlayerTask(playerRef.current, Math.random);
    if (r.ok) setPlayer(r.player);
    toast(r.message, r.ok ? 'good' : 'bad');
    message(r.message, r.ok ? '#d4a843' : '#e07060');
    return r.ok;
  }, [setPlayer, toast, message]);

  /** Spend Slayer Points in Master Thorne's reward shop. */
  const buySlayerItem = useCallback((id: string, skill?: SkillId) => {
    const r = buySlayerReward(playerRef.current, id, skill);
    if (r.ok) setPlayer(r.player);
    toast(r.message, r.ok ? 'good' : 'bad');
    if (r.levelUp) celebrate(r.levelUp.skill, r.levelUp.level);
    return r.ok;
  }, [setPlayer, toast, celebrate]);

  /** Auto-loot on: drops go to the bag. Off: they fall to the ground as piles to pick up. */
  const setAutoLoot = useCallback((on: boolean) => {
    setPlayer((p) => (p.autoLoot === on ? p : { ...p, autoLoot: on }));
  }, [setPlayer]);

  /** Pick up a ground pile; whatever doesn't fit stays on the ground. */
  const pickupGroundLoot = useCallback((key: string) => {
    const pile = groundLootRef.current.find((g) => g.key === key);
    // 3D overworld piles are reached by walking (any region); 2D only offers the current region's.
    if (!pile || (pile.zone !== zoneRef.current && !sceneActiveRef.current)) return false;
    if (Date.now() >= pile.expiresAt) {
      // Expired piles are gone even if the 100 ms sweep hasn't removed them yet.
      updateGroundLoot((g) => g.filter((x) => x.key !== key));
      return false;
    }
    const r = pickupLoot(playerRef.current, pile.items);
    if (!r.picked.length) {
      toast('Your inventory is full.', 'bad');
      return false;
    }
    setPlayer(r.player);
    updateGroundLoot((g) =>
      r.left.length ? g.map((x) => (x.key === key ? { ...x, items: r.left } : x)) : g.filter((x) => x.key !== key),
    );
    const parts = r.picked.map((i) => `${i.qty > 1 ? `${i.qty} \u00d7 ` : ''}${getItem(i.id).name}`);
    toast(`Picked up: ${parts.join(', ')}`, 'loot');
    pushFx([makeFx('loot', PLAYER_KEY, parts.join(', '))]);
    if (r.left.length) toast('Inventory full! Some items are still on the ground.', 'bad');
    return true;
  }, [setPlayer, toast, pushFx, updateGroundLoot]);

  /** The 3D scene reports the player reached `key` (monster or resource spot). */
  const arrive = useCallback((key: string) => {
    // Walking onto a ground-loot pile picks it up.
    if (isLootKey(key)) {
      pickupGroundLoot(key);
      return;
    }
    const ap = approachRef.current;
    if (!ap || ap.key !== key) return;
    approachRef.current = null;
    const now = performance.now();
    lastTickRef.current = activityRef.current.type === 'combat' ? now - TICK_MS + FIRST_SWING_MS : now;
  }, [pickupGroundLoot]);

  const startCook = useCallback(
    (rawId: string) => {
      if (!RECIPE_MAP[rawId]) return;
      stopCombat();
      setActivity({ type: 'cook', rawId });
    },
    [setActivity, stopCombat],
  );

  /**
   * Toggle Auto-Fight. Turning it off while waiting for a respawn (combat activity
   * but no live encounter) ends combat immediately so the player is never stuck.
   */
  const setAutoFight = useCallback(
    (on: boolean) => {
      autoFightRef.current = on;
      setAutoFightState(on);
      if (!on && activityRef.current.type === 'combat' && !encRef.current) stopCombat();
    },
    [stopCombat],
  );

  const stopActivity = useCallback(() => {
    if (activityRef.current.type === 'combat') flee();
    else setActivity({ type: 'idle' });
  }, [flee, setActivity]);

  // ------------------------------------------------------------ main loop

  const tickFns = useRef({ doCombatTick, doSkillTick, stopCombat, setPlayer });
  tickFns.current = { doCombatTick, doSkillTick, stopCombat, setPlayer };

  useEffect(() => {
    let lastRegen = performance.now();
    const iv = setInterval(() => {
      const now = performance.now();
      // respawns
      if (spawnsRef.current.some((s) => s.dead && Date.now() >= s.respawnAt)) {
        const revived: string[] = [];
        updateSpawns((list) =>
          list.map((s) => {
            const next = reviveIfDue(s, Date.now());
            if (next === s) return s;
            revived.push(s.key);
            return next;
          }),
        );
        pushFx(revived.map((k) => makeFx('revive', k)));
        const tk = targetRef.current;
        if (tk && revived.includes(tk) && autoFightRef.current && activityRef.current.type === 'combat') {
          const sp = spawnsRef.current.find((s) => s.key === tk)!;
          encRef.current = startEncounter(sp.monsterId);
          lastTickRef.current = now - TICK_MS + 650;
        }
      }
      // expired ground loot
      if (groundLootRef.current.some((g) => Date.now() >= g.expiresAt)) {
        updateGroundLoot((g) => g.filter((x) => Date.now() < x.expiresAt));
      }
      const a = activityRef.current;
      if (encRef.current) lastRegen = now;
      else if (now - lastRegen >= 2500) {
        lastRegen = now;
        tickFns.current.setPlayer(p => regenMana(p, false));
      }
      if (a.type === 'idle') return;
      const ap = approachRef.current;
      if (ap) {
        if (sceneActiveRef.current && now < ap.deadline) {
          setProgress(0);
          return;
        }
        // A stalled resource walk must never turn into remote gathering.
        if (sceneActiveRef.current && a.type === 'gather') {
          setActivity({ type: 'idle' });
          return;
        }
        // 3D scene went away (unmounted / hidden) or never reported arrival: start anyway.
        approachRef.current = null;
        lastTickRef.current = a.type === 'combat' ? now - TICK_MS + FIRST_SWING_MS : now;
      }
      if (a.type === 'combat' && !encRef.current && !autoFightRef.current) {
        // Respawn wait with Auto-Fight off: nothing to fight, drop back to idle.
        tickFns.current.stopCombat();
        return;
      }
      const waiting = a.type === 'combat' && !encRef.current;
      const elapsed = now - lastTickRef.current;
      const interval = a.type === 'gather' ? skillTickMs(playerRef.current, a.nodeId) : TICK_MS;
      setProgress(waiting ? 0 : Math.min(1, elapsed / interval));
      if (!waiting && elapsed >= interval) {
        lastTickRef.current = now;
        if (a.type === 'combat') tickFns.current.doCombatTick();
        else tickFns.current.doSkillTick();
      }
    }, 100);
    return () => clearInterval(iv);
  }, [updateSpawns, pushFx, updateGroundLoot, setActivity]);

  const styleSkill = STYLE_INFO[player.combatStyle].skill;

  return useMemo(
    () => ({
      player, setPlayer, toasts, toast, levelUp, messages, message, fx, pushFx, zone, setZone, spawns, targetKey, target, flee, eat,
      activity, progress, startGather, startCook, stopActivity, autoFight, setAutoFight, styleSkill, celebrate,
      spawnGateId, travelThroughGate, activeNpcId, openNpc, closeNpc, acceptQuest, turnInQuest, castCombatSpell, spellVfx, spellCooldownUntil,
      tapResource, walkTo, arrive, setSceneActive,
      smelt, forge, takeSlayerTask, buySlayerItem, autoLoot: player.autoLoot, setAutoLoot, groundLoot, pickupGroundLoot,
      arrowVfx, lootBeamVfx,
      regionChange, fastTravel, regionBanner, teleport, rememberWorldPos, getWorldPos,
    }),
    [player, setPlayer, toasts, toast, levelUp, messages, message, fx, pushFx, zone, setZone, spawns, targetKey, target, flee, eat,
      activity, progress, startGather, startCook, stopActivity, autoFight, setAutoFight, styleSkill, celebrate,
      spawnGateId, travelThroughGate, activeNpcId, openNpc, closeNpc, acceptQuest, turnInQuest, castCombatSpell, spellVfx, spellCooldownUntil,
      tapResource, walkTo, arrive, setSceneActive,
      smelt, forge, takeSlayerTask, buySlayerItem, setAutoLoot, groundLoot, pickupGroundLoot, arrowVfx, lootBeamVfx,
      regionChange, fastTravel, regionBanner, teleport, rememberWorldPos, getWorldPos],
  );
}

export type GameApi = ReturnType<typeof useGameState>;
