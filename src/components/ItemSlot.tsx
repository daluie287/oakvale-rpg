import { getItem } from '../engine/items.ts';
import { fmtNum, stackColor } from '../lib/format.ts';
import { ItemIcon } from './Icons.tsx';

export function ItemSlot({ id, qty, onClick, selected, size = 34, dim }: { id?: string; qty?: number; onClick?: () => void; selected?: boolean; size?: number; dim?: boolean }) {
  const def = id ? getItem(id) : null;
  return (
    <button
      type="button"
      className={`slot relative flex items-center justify-center w-full min-h-[44px] ${selected ? 'slot-selected' : ''} ${dim ? 'opacity-40' : ''}`}
      onClick={onClick}
      disabled={!id && !onClick}
      aria-pressed={onClick ? !!selected : undefined}
      aria-label={def ? `${def.name}${qty && qty > 1 ? ` x${qty}` : ''}` : 'Empty slot'}
    >
      {def && <ItemIcon id={def.id} size={size} />}
      {def && (def.stackable || (qty ?? 0) > 1) && (
        <span className="absolute top-0 left-0.5 text-[11px] font-mono font-bold leading-none" style={{ color: stackColor(qty ?? 0), textShadow: '1px 1px 0 #000' }}>
          {fmtNum(qty ?? 0)}
        </span>
      )}
    </button>
  );
}
