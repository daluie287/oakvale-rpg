import { unlockAudio } from '../lib/sound.ts';
import { useRef, useState } from 'react';
import type { Player } from '../engine/player.ts';
import { checkHealth, normalizeServerUrl } from '../lib/api.ts';
import { exportSave, importSave, type Session, type Settings } from '../lib/storage.ts';
import { Modal, Toggle } from './ui.tsx';

export default function SettingsModal(props: {
  settings: Settings;
  onSettings: (s: Settings) => void;
  onClose: () => void;
  player?: Player;
  session?: Session | null;
  onImport?: (p: Player) => void;
  onLogout?: () => void;
}) {
  const { settings } = props;
  const [url, setUrl] = useState(settings.serverUrl);
  const [status, setStatus] = useState('');
  const [importText, setImportText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const test = async () => {
    setStatus('Checking…');
    const ok = await checkHealth(normalizeServerUrl(url), 5000);
    setStatus(ok ? '✓ Server is online' : '✗ Could not reach an Oakvale server there');
  };

  const save = () => {
    props.onSettings({ ...settings, serverUrl: normalizeServerUrl(url) });
    setStatus('Saved. Log out and back in to switch servers.');
  };

  const download = () => {
    if (!props.player) return;
    const blob = new Blob([exportSave(props.player)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `oakvale-${props.player.name}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const copy = async () => {
    if (!props.player) return;
    try {
      await navigator.clipboard.writeText(exportSave(props.player));
      setStatus('Save copied to clipboard.');
    } catch {
      setImportText(exportSave(props.player));
      setStatus('Clipboard blocked — save shown in the box below.');
    }
  };

  const doImport = (text: string) => {
    try {
      const p = importSave(text);
      if (!confirm(`Replace your current progress with "${p.name}"'s save?`)) return;
      props.onImport?.(p);
      setStatus('Save imported!');
      setImportText('');
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  return (
    <Modal title="Settings" onClose={props.onClose}>
      <div className="flex flex-col gap-4 text-sm">
        <section>
          <h3 className="text-gold font-bold mb-1">Display</h3>
          <Toggle on={settings.music} onChange={(music) => {
            if (music) unlockAudio();
            props.onSettings({ ...settings, music });
          }} label="Music" />
          <Toggle on={settings.use3D} onChange={(v) => props.onSettings({ ...settings, use3D: v })} label={settings.use3D ? '3D world (Three.js)' : '2D mode'} />
        </section>

        <section>
          <h3 className="text-gold font-bold mb-1">Multiplayer Server URL</h3>
          <p className="text-parch-dim text-xs mb-1.5">Leave blank to auto-detect (same site). Example: https://oakvale-rpg.onrender.com</p>
          <input
            className="w-full min-h-[44px] px-3 rounded bg-black/40 border border-edge text-parch text-base"
            value={url}
            autoCapitalize="none"
            autoCorrect="off"
            inputMode="url"
            placeholder="(same origin)"
            onChange={(e) => setUrl(e.target.value)}
          />
          <div className="flex gap-1.5 mt-1.5">
            <button className="btn flex-1" onClick={test}>
              Test
            </button>
            <button className="btn btn-gold flex-1" onClick={save}>
              Save
            </button>
          </div>
        </section>

        {props.player && (
          <section>
            <h3 className="text-gold font-bold mb-1">Save data</h3>
            <div className="flex gap-1.5 mb-1.5">
              <button className="btn flex-1" onClick={download}>
                Export file
              </button>
              <button className="btn flex-1" onClick={copy}>
                Copy JSON
              </button>
            </div>
            <textarea
              className="w-full h-24 p-2 rounded bg-black/40 border border-edge text-parch font-mono text-xs"
              placeholder="Paste a save JSON here to import…"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
            <div className="flex gap-1.5 mt-1.5">
              <button className="btn flex-1" disabled={!importText.trim()} onClick={() => doImport(importText)}>
                Import pasted
              </button>
              <button className="btn flex-1" onClick={() => fileRef.current?.click()}>
                Import file
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) doImport(await f.text());
                  e.target.value = '';
                }}
              />
            </div>
          </section>
        )}

        {status && <p className="text-xs text-gold">{status}</p>}

        {props.session && (
          <section className="border-t border-edge pt-3">
            <p className="text-xs text-parch-dim mb-1.5">
              Signed in as <b className="text-parch">{props.session.username}</b> · {props.session.mode === 'server' ? 'Server account' : props.session.guest ? 'Guest (this device)' : 'Device account'}
            </p>
            <button className="btn btn-red w-full" onClick={props.onLogout}>
              Log out
            </button>
          </section>
        )}
        <p className="text-[10px] text-parch-dim text-center">Oakvale RPG v1.0 · works offline</p>
      </div>
    </Modal>
  );
}
