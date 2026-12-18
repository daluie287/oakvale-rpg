import { useEffect, useState } from 'react';
import { newPlayer, sanitizePlayer, type Player } from './engine/player.ts';
import { api, ApiError } from './lib/api.ts';
import { enterGame, type GameBoot } from './lib/enterGame.ts';
import { pickServerPlayer, type ServerFetch, type ServerSync } from './lib/serverLoad.ts';
import {
  loadAccounts, loadGuest, loadServerBackup, loadSession, loadSettings, saveSession, saveSettings, type Session, type Settings,
} from './lib/storage.ts';
import Game from './components/Game.tsx';
import Login from './components/Login.tsx';
import SettingsModal from './components/SettingsModal.tsx';

type Boot = { status: 'loading' } | { status: 'login' } | GameBoot;

async function resume(session: Session): Promise<{ player: Player; sync?: ServerSync } | null> {
  if (session.mode === 'local') {
    if (session.guest) return { player: loadGuest() };
    const acc = loadAccounts()[session.username.toLowerCase()];
    return acc ? { player: sanitizePlayer(acc.save) ?? newPlayer(acc.display) } : null;
  }
  let fetched: ServerFetch;
  try {
    fetched = { ok: true, save: (await api.getSave(session.serverUrl, session.token)).save };
  } catch (e) {
    // Invalid/expired token → log in again. Network failure → keep playing from backup (unverified).
    if (e instanceof ApiError && e.status === 401) return null;
    fetched = { ok: false };
  }
  return pickServerPlayer(session.username, fetched, loadServerBackup(session.username));
}

export default function App() {
  const [settings, setSettingsState] = useState<Settings>(loadSettings);
  const [boot, setBoot] = useState<Boot>({ status: 'loading' });
  const [showSettings, setShowSettings] = useState(false);

  const setSettings = (s: Settings) => {
    setSettingsState(s);
    saveSettings(s);
  };

  useEffect(() => {
    const s = loadSession();
    if (!s) return setBoot({ status: 'login' });
    resume(s).then((r) => {
      if (r) setBoot(enterGame(s, r.player, r.sync));
      else {
        saveSession(null);
        setBoot({ status: 'login' });
      }
    });
  }, []);

  if (boot.status === 'loading') {
    return <div className="h-full flex items-center justify-center title-gold text-2xl">Loading Oakvale…</div>;
  }

  if (boot.status === 'login') {
    return (
      <>
        <Login
          settings={settings}
          onOpenSettings={() => setShowSettings(true)}
          onLogin={(session, player, sync) => {
            saveSession(session);
            setBoot(enterGame(session, player, sync));
          }}
        />
        {showSettings && <SettingsModal settings={settings} onSettings={setSettings} onClose={() => setShowSettings(false)} />}
      </>
    );
  }

  return (
    <Game
      key={boot.session.username}
      session={boot.session}
      initial={boot.player}
      boosted={boot.boosted}
      boostEligible={boot.boostEligible}
      serverSync={boot.sync}
      settings={settings}
      onSettings={setSettings}
      onLogout={() => {
        saveSession(null);
        setBoot({ status: 'login' });
      }}
    />
  );
}
