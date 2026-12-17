/**
 * The top-level game controller hook: owns the Player, the current activity
 * (combat or skilling), toasts, chat messages and floating fx.
 * All rules live in src/engine — this file only wires timers to them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  combatTick, eatAt, flee as engineFlee, startEncounter, STYLE_INFO, TICK_MS, type CombatEvent, type Encounter,
} from '../engine/combat.ts';
import { getItem, TIER_INFO, type TierId } from '../engine/items.ts';
import { getMonster, ZONE_MAP, type ZoneId } from '../engine/monsters.ts';
import { maxHp, type Player } from '../engine/player.ts';
import { cook, gather, GATHER_NODES, RECIPE_MAP } from '../engine/skilling.ts';
import { SKILL_NAMES, SKILL_SHORT, type SkillId } from '../engine/xp.ts';
import { makeFx, type FxEvent } from '../world/fx.ts';
import { PLAYER_KEY } from '../world/constants.ts';
import type { GearTints } from '../world/builders.ts';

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
  | { type: 'gather'; nodeId: string }
  | { type: 'cook'; rawId: string };

export const RESPAWN_MS = 4000;
const MAX_FX = 60;
const MAX_MSGS = 40;

let uid = 1;

function spawnsFor(zone: ZoneId): Spawn[] {
  const z = ZONE_MAP[zone];
  return z.monsters.map((id, i) => ({ key: `${zone}-${i}-${id}`, monsterId: id, hp: getMonster(id).hp, dead: false, respawnAt: 0 }));
}

export function gearTints(p: Player): GearTints {
  const t = (slot: keyof Player['equipment']) => {
    const id = p.equipment[slot];
    return id ? (getItem(id).tier as TierId | undefined) : undefined;
  };
  return { weapon: t('weapon'), shield: t('shield'), helm: t('helm'), body: t('body'), legs: t('legs') };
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
  const [spawns, setSpawns] = useState<Spawn[]>(() => spawnsFor('farm'));
  const spawnsRef = useRef(spawns);
  const [targetKey, setTargetKey] = useState<string | null>(null);
  const targetRef = useRef<string | null>(null);
  const encRef = useRef<Encounter | null>(null);
  const [activity, setActivityState] = useState<Activity>({ type: 'idle' });
  const activityRef = useRef<Activity>(activity);
  const lastTickRef = useRef(0);
  const [progress, setProgress] = useState(0);
  const [autoFight, setAutoFightState] = useState(true);
  const autoFightRef = useRef(autoFight);
  autoFightRef.current = autoFight;

  const setPlayer = useCallback(
    (next: Player | ((p: Player) => Player)) => {
      const value = typeof next === 'function' ? next(playerRef.current) : next;
      if (value === playerRef.current) return;
      const stamped = { ...value, updatedAt: Date.now() };
      playerRef.current = stamped;
      setPlayerState(stamped);
      onChange(stamped);
    },
    [onChange],
  );

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = uid++;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2600);
  }, []);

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
    setProgress(0);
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

  const setZone = useCallback(
    (z: ZoneId) => {
      stopCombat();
      setZoneState(z);
      const s = spawnsFor(z);
      spawnsRef.current = s;
      setSpawns(s);
      message(`You travel to ${ZONE_MAP[z].name}.`);
    },
    [stopCombat, message],
  );

  const target = useCallback(
    (key: string) => {
      const sp = spawnsRef.current.find((s) => s.key === key);
      if (!sp || sp.dead) return;
      if (playerRef.current.hp <= 0) return;
      targetRef.current = key;
      setTargetKey(key);
      const enc = startEncounter(sp.monsterId);
      enc.monsterHp = sp.hp;
      encRef.current = enc;
      if (activityRef.current.type !== 'combat') {
        setActivity({ type: 'combat' });
        // Short walk-up before the first swing.
        lastTickRef.current = performance.now() - TICK_MS + 650;
      }
    },
    [setActivity],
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
            if (ev.lost.length) toast('Inventory full! Some loot was left behind.', 'bad');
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
    [celebrate, message, pushFx, toast],
  );

  const doCombatTick = useCallback(() => {
    const enc = encRef.current;
    const key = targetRef.current;
    if (!enc || !key) return;
    const res = combatTick(playerRef.current, enc, Math.random);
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
      if (zone !== 'farm') setZone('farm');
    }
  }, [handleCombatEvents, setPlayer, stopCombat, updateSpawns, pushFx, zone, setZone]);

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
    if (a.type === 'gather') res = gather(p, a.nodeId, Math.random);
    else if (a.type === 'cook') res = cook(p, a.rawId, Math.random);
    else return;
    setPlayer(res.player);
    if (res.success && res.xp) {
      const skill: SkillId = a.type === 'cook' ? 'cooking' : GATHER_NODES[a.nodeId].skill;
      pushFx([makeFx('xp', PLAYER_KEY, `+${res.xp} ${SKILL_SHORT[skill]}`)]);
    }
    if (res.success || res.stop || a.type === 'cook') message(res.message, res.success ? undefined : res.stop ? '#e07060' : '#a89a84');
    if (res.levelUp) celebrate(res.levelUp.skill, res.levelUp.level);
    if (res.stop) {
      toast(res.message, 'bad');
      setActivity({ type: 'idle' });
    }
  }, [setPlayer, pushFx, message, celebrate, toast, setActivity]);

  const startGather = useCallback(
    (nodeId: string) => {
      stopCombat();
      setActivity({ type: 'gather', nodeId });
      message(GATHER_NODES[nodeId].skill === 'woodcutting' ? `You begin chopping the ${GATHER_NODES[nodeId].name}.` : `You start fishing for ${GATHER_NODES[nodeId].name}.`);
    },
    [setActivity, stopCombat, message],
  );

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

  const tickFns = useRef({ doCombatTick, doSkillTick, stopCombat });
  tickFns.current = { doCombatTick, doSkillTick, stopCombat };

  useEffect(() => {
    const iv = setInterval(() => {
      const now = performance.now();
      // respawns
      if (spawnsRef.current.some((s) => s.dead && Date.now() >= s.respawnAt)) {
        const revived: string[] = [];
        updateSpawns((list) =>
          list.map((s) => {
            if (!s.dead || Date.now() < s.respawnAt) return s;
            revived.push(s.key);
            return { ...s, dead: false, hp: getMonster(s.monsterId).hp };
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
      const a = activityRef.current;
      if (a.type === 'idle') return;
      if (a.type === 'combat' && !encRef.current && !autoFightRef.current) {
        // Respawn wait with Auto-Fight off: nothing to fight, drop back to idle.
        tickFns.current.stopCombat();
        return;
      }
      const waiting = a.type === 'combat' && !encRef.current;
      const elapsed = now - lastTickRef.current;
      setProgress(waiting ? 0 : Math.min(1, elapsed / TICK_MS));
      if (!waiting && elapsed >= TICK_MS) {
        lastTickRef.current = now;
        if (a.type === 'combat') tickFns.current.doCombatTick();
        else tickFns.current.doSkillTick();
      }
    }, 100);
    return () => clearInterval(iv);
  }, [updateSpawns, pushFx]);

  const styleSkill = STYLE_INFO[player.combatStyle].skill;

  return useMemo(
    () => ({
      player, setPlayer, toasts, toast, levelUp, messages, message, fx, pushFx, zone, setZone, spawns, targetKey, target, flee, eat,
      activity, progress, startGather, startCook, stopActivity, autoFight, setAutoFight, styleSkill, celebrate,
    }),
    [player, setPlayer, toasts, toast, levelUp, messages, message, fx, pushFx, zone, setZone, spawns, targetKey, target, flee, eat,
      activity, progress, startGather, startCook, stopActivity, autoFight, setAutoFight, styleSkill, celebrate],
  );
}

export type GameApi = ReturnType<typeof useGameState>;
