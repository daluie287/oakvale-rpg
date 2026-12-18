import { useEffect, useState } from 'react';
import type { Player } from '../engine/player.ts';
import { api, checkHealth } from '../lib/api.ts';
import { pickServerPlayer, type ServerFetch, type ServerSync } from '../lib/serverLoad.ts';
import {
  listLocalAccounts, loadGuest, loadServerBackup, localLogin, localRegister, type Session, type Settings,
} from '../lib/storage.ts';
import { validateCredentials } from '../lib/validation.ts';
import { UiIcon } from './Icons.tsx';

function Logo() {
  return (
    <svg width="88" height="88" viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="30" fill="#2b251e" stroke="#d4a843" strokeWidth="3" />
      <rect x="29" y="34" width="6" height="16" fill="#6a4524" />
      <circle cx="32" cy="26" r="13" fill="#3f7a32" stroke="#1a1714" strokeWidth="1.5" />
      <circle cx="24" cy="31" r="7" fill="#4f8f34" stroke="#1a1714" strokeWidth="1.5" />
      <circle cx="40" cy="31" r="7" fill="#4f8f34" stroke="#1a1714" strokeWidth="1.5" />
      <path d="M46 46 L56 12 L58 13 L49 47 Z" fill="#c3c7cc" stroke="#1a1714" />
      <path d="M43 44 L52 47" stroke="#d4a843" strokeWidth="3" />
    </svg>
  );
}

export default function Login({ settings, onLogin, onOpenSettings }: { settings: Settings; onLogin: (s: Session, p: Player, sync?: ServerSync) => void; onOpenSettings: () => void }) {
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<'checking' | 'online' | 'offline'>('checking');
  const [useServer, setUseServer] = useState(true);
  const locals = listLocalAccounts();

  useEffect(() => {
    let alive = true;
    setServer('checking');
    checkHealth(settings.serverUrl).then((ok) => {
      if (!alive) return;
      setServer(ok ? 'online' : 'offline');
      setUseServer(ok);
    });
    return () => {
      alive = false;
    };
  }, [settings.serverUrl]);

  const submit = async (kind: 'login' | 'register') => {
    const v = validateCredentials(username, pin);
    if (v) return setError(v);
    setError('');
    setBusy(true);
    try {
      if (useServer && server === 'online') {
        const res = kind === 'login' ? await api.login(settings.serverUrl, username, pin) : await api.register(settings.serverUrl, username, pin);
        // Distinguish "server confirmed no save" from "could not fetch it": a blank stand-in must
        // never be uploaded over a real save we simply failed to download.
        let fetched: ServerFetch;
        try {
          fetched = { ok: true, save: (await api.getSave(settings.serverUrl, res.token)).save };
        } catch {
          fetched = { ok: false };
        }
        const picked = pickServerPlayer(res.username, fetched, loadServerBackup(res.username));
        const player = { ...picked.player, name: res.username };
        onLogin({ mode: 'server', username: res.username, token: res.token, serverUrl: settings.serverUrl }, player, picked.sync);
      } else {
        const player = kind === 'login' ? await localLogin(username, pin) : await localRegister(username, pin);
        onLogin({ mode: 'local', username: player.name, guest: false }, player);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const quickPlay = () => {
    onLogin({ mode: 'local', username: 'Guest', guest: true }, loadGuest());
  };

  return (
    <div className="min-h-full flex flex-col items-center justify-center p-4 pt-safe pb-safe overflow-x-hidden">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center mb-4">
          <Logo />
          <h1 className="title-gold text-4xl font-bold mt-2">Oakvale</h1>
          <p className="text-parch-dim text-sm italic">A low-poly retro adventure</p>
        </div>
        <form
          className="panel p-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit('login');
          }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5">
              <UiIcon name={server === 'online' ? 'wifi' : 'offline'} size={16} />
              {server === 'checking' ? 'Looking for server…' : server === 'online' ? 'Multiplayer server online' : 'Offline mode (this device)'}
            </span>
            <button type="button" className="underline text-parch-dim min-h-[44px] px-1" onClick={onOpenSettings}>
              Server settings
            </button>
          </div>
          {server === 'online' && (
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" className={`btn text-xs ${useServer ? 'btn-active' : ''}`} onClick={() => setUseServer(true)}>
                Online account
              </button>
              <button type="button" className={`btn text-xs ${!useServer ? 'btn-active' : ''}`} onClick={() => setUseServer(false)}>
                This device only
              </button>
            </div>
          )}
          <label className="flex flex-col gap-1 text-sm">
            Username
            <input
              className="min-h-[46px] px-3 rounded bg-black/40 border border-edge text-parch text-base"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              maxLength={20}
              value={username}
              onChange={(e) => setUsername(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))}
              placeholder="e.g. DavidTheBrave"
              list="local-accounts"
            />
            <datalist id="local-accounts">
              {locals.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            4-digit PIN
            <input
              className="min-h-[46px] px-3 rounded bg-black/40 border border-edge text-parch text-xl font-mono tracking-[0.5em]"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="current-password"
              maxLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="••••"
            />
          </label>
          {error && <p className="text-sm text-[#ff7a6a]">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="submit" className="btn btn-gold" disabled={busy}>
              Log in
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void submit('register')}>
              Create account
            </button>
          </div>
          <div className="flex items-center gap-2 text-parch-dim text-xs">
            <div className="flex-1 h-px bg-edge" /> or <div className="flex-1 h-px bg-edge" />
          </div>
          <button type="button" className="btn btn-green text-base" onClick={quickPlay}>
            ⚔ Quick Play (Guest)
          </button>
          <p className="text-[11px] text-parch-dim text-center">Guest & device accounts save on this device and work fully offline.</p>
        </form>
      </div>
    </div>
  );
}
