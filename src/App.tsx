import { useEffect, useState } from 'react';
import { newPlayer, sanitizePlayer, type Player } from './engine/player.ts';
import { api, ApiError } from './lib/api.ts';
import {
  loadAccounts, loadGuest, loadServerBackup, loadSession, loadSettings, saveSession, saveSettings, type Session, type Settings,
} from './lib/storage.ts';
import Game from './components/Game.tsx';
import Login from './components/Login.tsx';
import SettingsModal from './components/SettingsModal.tsx';

type Boot = { status: 'loading' } | { status: 'login' } | { status: 'game'; session: Session; player: Player };

async function resume(session: Session): Promise<Player | null> {
  if (session.mode === 'local') {
    if (session.guest) return loadGuest();
    const acc = loadAccounts()[session.username.toLowerCase()];
    return acc ? (sanitizePlayer(acc.save) ?? newPlayer(acc.display)) : null;
  }
  const backup = loadServerBackup(session.username);
  try {
    const r = await api.getSave(session.serverUrl, session.token);
    const remote = sanitizePlayer(r.save);
    if (remote && (!backup || remote.updatedAt >= backup.updatedAt)) return remote;
    return backup ?? remote ?? newPlayer(session.username);
  } catch (e) {
    // Invalid/expired token → log in again. Network failure → keep playing from backup.
    if (e instanceof ApiError && e.status === 401) return null;
    return backup ?? newPlayer(session.username);
  }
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
    resume(s).then((p) => {
      if (p) setBoot({ status: 'game', session: s, player: p });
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
          onLogin={(session, player) => {
            saveSession(session);
            setBoot({ status: 'game', session, player });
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
      settings={settings}
      onSettings={setSettings}
      onLogout={() => {
        saveSession(null);
        setBoot({ status: 'login' });
      }}
    />
  );
}
