import { resetMusic, setMusicEnabled, setTrack } from './music.ts';
/**
 * Maps the game's fx / toast / level-up streams to retro SFX (see sound.ts). Pure listener: it never
 * changes game state, and every sound is a no-op while muted or before the first user gesture.
 */
import { useEffect, useRef } from 'react';
import { SKILL_SHORT } from '../engine/xp.ts';
import type { GameApi } from '../game/useGameState.ts';
import { PLAYER_KEY } from '../world/constants.ts';
import type { FxEvent } from '../world/fx.ts';
import { findResource } from '../world/navigation.ts';
import {
  installAudioUnlock, playBowTwang, playLevelUp, playLootChime, playSkillingClink, playSpell, playSwordHit, playTeleport, setSoundEnabled,
} from './sound.ts';

/** Play the sounds for a batch of new fx events (exported for tests). */
export function soundsForFx(batch: FxEvent[]) {
  const hasArrow = batch.some((e) => e.kind === 'arrow');
  const spell = batch.find((e) => e.spellVfx);
  if (spell?.spellVfx) playSpell(spell.spellVfx.spellId);
  if (hasArrow) playBowTwang();
  // A spell or arrow already voices the hero's attack; otherwise the hero's swing is a melee hit.
  if (!spell && !hasArrow && batch.some((e) => e.kind === 'swing' && e.anchor === PLAYER_KEY)) playSwordHit();
  const beam = batch.find((e) => e.kind === 'lootBeam' && e.lootBeam?.rare);
  if (beam) playLootChime(true);
  const clink =
    batch.some((e) => e.kind === 'node' && findResource(e.anchor)?.kind !== 'fish') ||
    batch.some((e) => e.kind === 'xp' && e.text?.endsWith(` ${SKILL_SHORT.smithing}`));
  if (clink) playSkillingClink();
  if (batch.some((e) => e.kind === 'teleport')) playTeleport();
}

export function useGameSounds(game: GameApi, enabled: boolean, music: boolean, battle: boolean) {
  useEffect(() => setTrack(battle ? 'boss' : game.zone), [battle, game.zone]);
  useEffect(() => setMusicEnabled(music), [music]);
  useEffect(() => resetMusic, []);
  useEffect(() => installAudioUnlock(), []);
  useEffect(() => setSoundEnabled(enabled), [enabled]);

  const lastFx = useRef(game.fx.length ? game.fx[game.fx.length - 1].id : 0);
  useEffect(() => {
    const fresh = game.fx.filter((e) => e.id > lastFx.current);
    if (!fresh.length) return;
    lastFx.current = fresh[fresh.length - 1].id;
    soundsForFx(fresh);
  }, [game.fx]);

  const lastToast = useRef(game.toasts.length ? game.toasts[game.toasts.length - 1].id : 0);
  useEffect(() => {
    const fresh = game.toasts.filter((t) => t.id > lastToast.current);
    if (!fresh.length) return;
    lastToast.current = fresh[fresh.length - 1].id;
    if (fresh.some((t) => t.kind === 'loot')) playLootChime(false);
  }, [game.toasts]);

  const levelId = game.levelUp?.id;
  useEffect(() => {
    if (levelId) playLevelUp();
  }, [levelId]);
}
