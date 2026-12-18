import { unlockAudio } from '../lib/sound.ts';
import type { BoostLevel } from '../engine/boost.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Player } from '../engine/player.ts';
import { SKILL_NAMES } from '../engine/xp.ts';
import { useGameState } from '../game/useGameState.ts';
import { api } from '../lib/api.ts';
import { createSaveScheduler, type SaveScheduler } from '../lib/saveScheduler.ts';
import { createServerUploader, type ServerSync } from '../lib/serverLoad.ts';
import { localSave, saveGuest, saveServerBackup, type Session, type Settings } from '../lib/storage.ts';
import Hud, { type SyncStatus } from './Hud.tsx';
import SettingsModal from './SettingsModal.tsx';
import TabBar, { type TabId } from './TabBar.tsx';
import BagBankTab from './tabs/BagBankTab.tsx';
import CombatTab from './tabs/CombatTab.tsx';
import GearShopTab from './tabs/GearShopTab.tsx';
import PartyQuestTab from './tabs/PartyQuestTab.tsx';
import SkillsTab from './tabs/SkillsTab.tsx';
import { usedSlots, INVENTORY_SIZE } from '../engine/inventory.ts';
import { useGameSounds } from '../lib/useGameSounds.ts';
import { useRareBanner } from '../lib/useRareBanner.ts';
import type { StationKind } from '../world/navigation.ts';
import type { SkillsView } from './tabs/SkillsTab.tsx';

/** Cloud save: debounce changes, but never wait longer than SERVER_SAVE_MAX_WAIT while dirty. */
const SERVER_SAVE_DEBOUNCE = 2000;
const SERVER_SAVE_MAX_WAIT = 8000;

export default function Game({ session, initial, boosted = false, boostLevel = false, serverSync, settings, onSettings, onLogout }: {
  session: Session; initial: Player; boosted?: boolean; boostLevel?: BoostLevel; serverSync?: ServerSync;
  settings: Settings; onSettings: (s: Settings) => void; onLogout: () => void;
}) {
  const [tab, setTab] = useState<TabId>('world');
  const [showSettings, setShowSettings] = useState(false);
  const [sync, setSync] = useState<SyncStatus>(session.mode === 'server' ? 'synced' : 'local');
  const latest = useRef(initial);
  const localTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Server mode: uploads go through this (it reconciles an unverified load before the first PUT).
  const uploaderRef = useRef<ReturnType<typeof createServerUploader> | null>(null);
  // Set once useGameState exists (below); the uploader swaps in an adopted server save through it.
  const gameRef = useRef<{ setPlayer: (p: Player) => void; toast: (t: string, k?: 'good' | 'bad' | 'info') => void } | null>(null);

  const persistLocal = useCallback(() => {
    const p = latest.current;
    // A blank stand-in (server unreachable, no backup) must never become a "newer" device backup.
    if (session.mode === 'server' && uploaderRef.current?.unverifiedFallback) return;
    if (session.mode === 'server') saveServerBackup(session.username, p);
    else if (session.guest) saveGuest(p);
    else localSave(session.username, p);
  }, [session]);

  // One scheduler per session: serializes PUTs and guarantees a save at least every 8 s while dirty.
  const schedulerRef = useRef<SaveScheduler | null>(null);
  useEffect(() => {
    if (session.mode !== 'server') return;
    const uploader = createServerUploader({
      sync: serverSync,
      boostLevel,
      getSave: () => api.getSave(session.serverUrl, session.token),
      putSave: (p, opts) => api.putSave(session.serverUrl, session.token, p, opts),
      latest: () => latest.current,
      replace: (p, { adopted, boosted: b }) => {
        latest.current = p;
        gameRef.current?.setPlayer(p); // → onChange: backs it up and marks it dirty for upload
        if (adopted) gameRef.current?.toast('Loaded your saved progress from the server.', 'good');
        if (b) gameRef.current?.toast(`Level ${boostLevel} boost applied!`, 'good');
      },
    });
    uploaderRef.current = uploader;
    const sched = createSaveScheduler({
      debounceMs: SERVER_SAVE_DEBOUNCE,
      maxWaitMs: SERVER_SAVE_MAX_WAIT,
      save: async ({ keepalive }) => {
        setSync('saving');
        try {
          await uploader.save({ keepalive });
          setSync('synced');
        } catch (e) {
          setSync('offline');
          throw e;
        }
      },
    });
    schedulerRef.current = sched;
    // Anything changed before the scheduler existed (e.g. a fast first tick) still gets saved.
    // A save boosted on load (App.enterGame) is new too: upload it through the normal path.
    // So is a device backup newer than the server save (e.g. a boost whose upload failed before a
    // reload), and an unverified load must reconcile with the server as soon as it can.
    if (latest.current !== initial || boosted || (serverSync && serverSync.state !== 'synced')) sched.markDirty();
    return () => {
      void sched.flush({ keepalive: true });
      sched.dispose();
      if (schedulerRef.current === sched) schedulerRef.current = null;
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  const pushServer = useCallback(() => {
    const sched = schedulerRef.current;
    if (!sched) return Promise.resolve();
    sched.markDirty();
    return sched.flush();
  }, []);

  const onChange = useCallback(
    (p: Player) => {
      latest.current = p;
      if (localTimer.current) clearTimeout(localTimer.current);
      localTimer.current = setTimeout(persistLocal, 600);
      schedulerRef.current?.markDirty();
    },
    [persistLocal],
  );

  const game = useGameState(initial, onChange);
  gameRef.current = game;
  const [battle, setBattle] = useState(false);
  useGameSounds(game, settings.sound, settings.music, tab === 'party' && battle);

  // Furnace / anvil (3D after the walk-up, 2D immediately) → Skills ▸ Smithing at the right section.
  const [skillsView, setSkillsView] = useState<SkillsView | null>(null);
  const onStation = useCallback((kind: StationKind) => {
    setSkillsView({ panel: 'smithing', section: kind === 'furnace' ? 'smelt' : 'forge', nonce: Date.now() });
    setTab('skills');
  }, []);

  // Celebratory rare-drop banner (auto-loot on or off); cleared on zone change.
  const rareBanner = useRareBanner(game.lootBeamVfx);

  const announced = useRef(false);
  useEffect(() => {
    if (!boosted || announced.current) return;
    announced.current = true;
    game.toast(`Level ${boostLevel} boost applied!`, 'good');
  }, [boosted, game]);

  // Flush saves when the app is backgrounded / closed (iOS kills tabs aggressively).
  useEffect(() => {
    const flush = () => {
      persistLocal();
      // keepalive lets the PUT outlive the page; serialized behind any in-flight save.
      void schedulerRef.current?.flush({ keepalive: true });
    };
    const onVis = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [persistLocal]);

  // Retry server sync periodically when offline.
  useEffect(() => {
    if (session.mode !== 'server' || sync !== 'offline') return;
    const iv = setInterval(() => void pushServer(), 15000);
    return () => clearInterval(iv);
  }, [session.mode, sync, pushServer]);

  const toggle3D = () => onSettings({ ...settings, use3D: !settings.use3D });
  const webglFail = useCallback(() => {
    game.toast('3D unavailable — switched to 2D mode.', 'bad');
    onSettings({ ...settings, use3D: false });
  }, [game, onSettings, settings]);

  const full = usedSlots(game.player.inventory) >= INVENTORY_SIZE;

  return (
    <div className="min-h-full flex flex-col overflow-x-hidden">
      <Hud
        player={game.player}
        use3D={settings.use3D}
        onToggle3D={toggle3D}
        sync={sync}
        serverMode={session.mode === 'server'}
        onSettings={() => (sync === 'offline' ? void pushServer() : setShowSettings(true))}
        music={settings.music}
        onToggleMusic={() => {
          if (!settings.music) unlockAudio();
          onSettings({ ...settings, music: !settings.music });
        }}
        sound={settings.sound}
        onToggleSound={() => onSettings({ ...settings, sound: !settings.sound })}
      />

      <main className="flex-1 w-full max-w-2xl mx-auto px-2 pt-2 pb-[calc(72px+env(safe-area-inset-bottom))] pl-safe pr-safe">
        {tab === 'world' && <CombatTab game={game} use3D={settings.use3D} onWebGLFail={webglFail} onNavigate={setTab} onStation={onStation} />}
        {tab === 'skills' && <SkillsTab key={skillsView?.nonce ?? 0} game={game} session={session} initialView={skillsView ?? undefined} />}
        {tab === 'bag' && <BagBankTab game={game} />}
        {tab === 'gear' && <GearShopTab game={game} />}
        {tab === 'party' && <PartyQuestTab onBattle={setBattle} game={game} session={session} use3D={settings.use3D} onWebGLFail={webglFail} />}
        <button className="mt-3 w-full text-xs text-parch-dim underline min-h-[44px]" onClick={() => setShowSettings(true)}>
          Settings · Save export/import · Log out
        </button>
      </main>

      <TabBar tab={tab} onTab={setTab} badges={full ? { bag: 'FULL' } : undefined} />

      {/* Toasts */}
      <div className="fixed top-[calc(64px+env(safe-area-inset-top))] inset-x-0 z-40 flex flex-col items-center gap-1 pointer-events-none px-3">
        {game.toasts.map((t) => (
          <div
            key={t.id}
            className={`toast panel px-3 py-1.5 text-sm max-w-sm text-center ${t.kind === 'bad' ? 'text-[#ff8a7a]' : t.kind === 'loot' ? 'text-gold' : t.kind === 'good' ? 'text-[#9fe0a0]' : 'text-parch'}`}
          >
            {t.text}
          </div>
        ))}
      </div>

      {/* Rare drop celebration */}
      {rareBanner && (
        <div key={rareBanner.id} className="fixed inset-x-0 top-[calc(112px+env(safe-area-inset-top))] z-40 flex justify-center pointer-events-none px-4" data-testid="rare-banner">
          <div className="rare-banner panel px-4 py-2 text-center">
            <div className="text-[11px] font-mono tracking-widest text-[#c58cff]">RARE DROP!</div>
            <div className="title-gold text-lg font-bold">{rareBanner.name}</div>
          </div>
        </div>
      )}

      {/* Level-up celebration */}
      {game.levelUp && (
        <div key={game.levelUp.id} className="fixed inset-x-0 top-[30%] z-50 flex justify-center pointer-events-none px-4">
          <div className="levelup panel px-6 py-4 text-center">
            <div className="title-gold text-2xl font-bold">Level Up!</div>
            <div className="text-parch mt-1">
              {SKILL_NAMES[game.levelUp.skill]} is now level <span className="text-gold font-bold text-xl">{game.levelUp.level}</span>
            </div>
          </div>
        </div>
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSettings={onSettings}
          onClose={() => setShowSettings(false)}
          player={game.player}
          session={session}
          onImport={(p) => game.setPlayer({ ...p, name: session.mode === 'server' ? session.username : p.name })}
          onLogout={() => {
            persistLocal();
            void schedulerRef.current?.flush({ keepalive: true });
            onLogout();
          }}
        />
      )}
    </div>
  );
}
