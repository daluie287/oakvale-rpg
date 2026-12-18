import { maxHp, maxMana, playerCombatLevel, type Player } from '../engine/player.ts';
import { fmtNum } from '../lib/format.ts';
import { CoinsIcon, UiIcon } from './Icons.tsx';
import { Bar } from './ui.tsx';

export type SyncStatus = 'local' | 'synced' | 'saving' | 'offline';

export default function Hud({ player, use3D, onToggle3D, sync, serverMode, onSettings, sound, onToggleSound, music, onToggleMusic }: {
  player: Player; use3D: boolean; onToggle3D: () => void; sync: SyncStatus; serverMode: boolean; onSettings: () => void;
  /** Retro SFX on/off (persisted in Settings); the button only renders when a toggle is supplied. */
  music?: boolean; onToggleMusic?: () => void;
  sound?: boolean; onToggleSound?: () => void;
}) {
  const mhp = maxHp(player);
  const low = player.hp < mhp * 0.4;
  return (
    <header className="sticky top-0 z-30 bg-[#211c17]/95 backdrop-blur border-b-2 border-edge pt-safe pl-safe pr-safe">
      <div className="flex items-center gap-0.5 sm:gap-1.5 px-1 py-1.5 max-w-2xl mx-auto">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold truncate text-parch leading-tight">{player.name}</div>
          <div className="truncate text-[10px] font-mono text-gold leading-tight">Combat {playerCombatLevel(player)}</div>
        </div>
        <div className="flex-1 min-w-[70px] flex flex-col gap-0.5">
          <div className={low ? 'animate-pulse' : ''}>
            <Bar value={player.hp} max={mhp} height={14} label={`${player.hp}/${mhp}`} />
          </div>
          <div data-testid="hud-mana" aria-label={`Mana ${player.mana} of ${maxMana(player)}`}>
            <Bar value={player.mana} max={maxMana(player)} color="#2f7fe0" back="#16233a" height={11} label={`${player.mana}/${maxMana(player)} mp`} />
          </div>
        </div>
        <div className="flex flex-col items-center text-gold font-mono text-[10px] max-w-[64px] truncate">
          <CoinsIcon size={16} />
          {fmtNum(player.gp)}
        </div>
        {onToggleMusic && (
          <button className={`w-11 h-11 shrink-0 flex flex-col items-center justify-center rounded border border-edge bg-black/30 text-[8px] font-mono ${music ? "text-gold" : "text-parch-dim"}`}
            onClick={onToggleMusic} aria-label={music ? "Music on (tap to mute)" : "Music off (tap to unmute)"}
            aria-pressed={!!music} data-testid="music-toggle">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M5 3l9-2v10a3 2 -20 1 1-1.5-1.7V5l-6 1.4V13A3 2 -20 1 1 5 11.3Z" />
              {!music && <path stroke="currentColor" d="M1 1l14 14" />}
            </svg>BGM
          </button>
        )}
        {onToggleSound && (
          <button
            className={`w-11 h-11 shrink-0 flex flex-col items-center justify-center rounded border border-edge bg-black/30 text-[8px] font-mono ${sound ? 'text-parch' : 'text-parch-dim'}`}
            onClick={onToggleSound}
            aria-label={sound ? 'Sound on (tap to mute)' : 'Sound off (tap to unmute)'}
            aria-pressed={!!sound}
            data-testid="sound-toggle"
          >
            <UiIcon name={sound ? 'sound' : 'mute'} size={16} />
            {sound ? 'SFX' : 'MUTE'}
          </button>
        )}
        <button className="w-11 h-11 shrink-0 flex flex-col items-center justify-center rounded border border-edge bg-black/30 text-[9px] font-mono" onClick={onToggle3D} aria-label="Toggle 3D/2D">
          <UiIcon name={use3D ? 'cube' : 'flat'} size={16} />
          {use3D ? '3D' : '2D'}
        </button>
        <button
          className="w-11 h-11 shrink-0 flex flex-col items-center justify-center rounded border border-edge bg-black/30 text-[8px] font-mono"
          onClick={onSettings}
          aria-label="Settings"
          title={serverMode ? `Server · ${sync}` : 'Offline'}
        >
          <span className={serverMode ? (sync === 'offline' ? 'text-crimson' : 'text-heal') : 'text-parch-dim'}>
            <UiIcon name={serverMode ? (sync === 'offline' ? 'offline' : 'wifi') : 'settings'} size={16} />
          </span>
          {serverMode ? (sync === 'offline' ? 'RETRY' : 'SERVER') : 'OFFLINE'}
        </button>
      </div>
    </header>
  );
}
