import { ZONES } from '../engine/monsters.ts';
import type { GameApi } from '../game/useGameState.ts';
import { BottomSheet } from './ItemActionSheet.tsx';

export default function FastTravelSheet({ game, onClose }: {
  game: Pick<GameApi, 'zone' | 'fastTravel'>;
  onClose: () => void;
}) {
  return (
    <BottomSheet label="Fast Travel" testId="fast-travel" onClose={onClose}
      header={<div><h2 className="text-gold">Lodestone Fast Travel</h2>
        <p className="text-xs text-parch-dim">Levels show recommended combat strength.</p></div>}>
      <div className="grid gap-1.5">
        {ZONES.map(({ id, name, recommended }) => (
          <button key={id} className="btn flex items-center py-1 w-full text-sm gap-2"
            aria-current={game.zone === id ? 'location' : undefined}
            onClick={() => { game.fastTravel(id); onClose(); }}>
            <span className="flex-1 text-left">
              {id === 'farm' ? <><strong className="block text-sky-300">Home Teleport</strong>Oakvale Farm Bank</> : name}
            </span>
            {game.zone === id && <span className="rounded border border-gold px-1 text-xs text-gold">Here</span>}
            <span className="font-mono text-xs">Lv {recommended}+</span>
          </button>
        ))}
      </div>
    </BottomSheet>
  );
}
