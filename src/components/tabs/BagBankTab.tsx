import { useState } from 'react';
import { deposit, depositInventory, equip, withdraw } from '../../engine/economy.ts';
import { INVENTORY_SIZE, removeAt, usedSlots } from '../../engine/inventory.ts';
import { getItem, ITEM_LIST, sellPrice } from '../../engine/items.ts';
import type { GameApi } from '../../game/useGameState.ts';
import { fmtNum } from '../../lib/format.ts';
import { CoinsIcon } from '../Icons.tsx';
import { ItemSlot } from '../ItemSlot.tsx';
import { Panel } from '../ui.tsx';

export function InventoryGrid({ game, selected, onSelect }: { game: GameApi; selected: number | null; onSelect: (i: number | null) => void }) {
  return (
    <div className="grid grid-cols-4 gap-1">
      {game.player.inventory.map((s, i) => (
        <ItemSlot key={i} id={s?.id} qty={s?.qty} selected={selected === i} onClick={s ? () => onSelect(selected === i ? null : i) : undefined} />
      ))}
    </div>
  );
}

export default function BagBankTab({ game }: { game: GameApi }) {
  const { player } = game;
  const [sel, setSel] = useState<number | null>(null);
  const [bankSel, setBankSel] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const run = (r: { player: typeof player; ok: boolean; message: string }) => {
    if (r.ok) game.setPlayer(r.player);
    game.toast(r.message, r.ok ? 'info' : 'bad');
  };
  const slot = sel !== null ? player.inventory[sel] : null;
  const def = slot ? getItem(slot.id) : null;
  const order = new Map(ITEM_LIST.map((it, i) => [it.id, i]));
  const bankItems = Object.entries(player.bank)
    .filter(([id]) => !filter || getItem(id).name.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0));
  const bankValue = Object.entries(player.bank).reduce((n, [id, q]) => n + getItem(id).value * q, 0);

  return (
    <div className="flex flex-col gap-2">
      <Panel
        title="Inventory"
        right={
          <span className="font-mono text-xs flex items-center gap-2">
            <span className="flex items-center gap-1 text-gold">
              <CoinsIcon size={16} /> {fmtNum(player.gp)}
            </span>
            <span className={usedSlots(player.inventory) >= INVENTORY_SIZE ? 'text-crimson' : 'text-parch-dim'}>
              {usedSlots(player.inventory)} / {INVENTORY_SIZE}
            </span>
          </span>
        }
      >
        <InventoryGrid game={game} selected={sel} onSelect={setSel} />
        {slot && def && (
          <div className="mt-2 p-2 rounded bg-black/30 border border-edge">
            <div className="text-sm mb-1">
              <span className="text-gold">{def.name}</span>
              {slot.qty > 1 && <span className="text-parch-dim"> ×{fmtNum(slot.qty)}</span>}
              <span className="text-parch-dim text-xs ml-2">value {def.value} gp · sells {sellPrice(def.id)}</span>
            </div>
            {def.bonuses && (
              <div className="text-[11px] font-mono text-parch-dim mb-1">
                Atk +{def.bonuses.att} · Str +{def.bonuses.str} · Def +{def.bonuses.def} · req {def.req?.skill} {def.req?.level}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {def.kind === 'food' && (
                <button className="btn btn-green text-sm" onClick={() => (game.eat(sel!), setSel(null))}>
                  Eat (+{def.heal})
                </button>
              )}
              {def.slot && (
                <button className="btn btn-gold text-sm" onClick={() => (run(equip(player, sel!)), setSel(null))}>
                  Equip
                </button>
              )}
              <button className="btn text-sm" onClick={() => (run(deposit(player, sel!, 1)), setSel(null))}>
                Deposit 1
              </button>
              <button className="btn text-sm" onClick={() => (run(deposit(player, sel!, 'all')), setSel(null))}>
                Deposit All
              </button>
              <button
                className="btn btn-red text-sm"
                onClick={() => {
                  if (!confirm(`Drop ${def.name}? It will be gone forever.`)) return;
                  game.setPlayer({ ...player, inventory: removeAt(player.inventory, sel!, slot.qty).inv });
                  setSel(null);
                }}
              >
                Drop
              </button>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="Bank of Oakvale"
        right={
          <button className="btn text-xs" onClick={() => (run(depositInventory(player)), setSel(null))} disabled={usedSlots(player.inventory) === 0}>
            Deposit Inventory
          </button>
        }
      >
        <input
          className="w-full mb-2 min-h-[40px] px-3 rounded bg-black/40 border border-edge text-parch placeholder:text-parch-dim text-base"
          placeholder="Search bank…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {bankItems.length === 0 ? (
          <p className="text-sm text-parch-dim">{filter ? 'No matches.' : 'Your bank is empty. Tap an item in your inventory to deposit it.'}</p>
        ) : (
          <div className="grid grid-cols-5 gap-1">
            {bankItems.map(([id, q]) => (
              <ItemSlot key={id} id={id} qty={q} selected={bankSel === id} onClick={() => setBankSel(bankSel === id ? null : id)} />
            ))}
          </div>
        )}
        {bankSel && player.bank[bankSel] && (
          <div className="mt-2 p-2 rounded bg-black/30 border border-edge">
            <div className="text-sm mb-1">
              <span className="text-gold">{getItem(bankSel).name}</span> <span className="text-parch-dim">×{fmtNum(player.bank[bankSel])}</span>
            </div>
            <div className="flex gap-1.5">
              {[1, 5].map((n) => (
                <button key={n} className="btn text-sm flex-1" onClick={() => run(withdraw(player, bankSel, n))}>
                  Withdraw {n}
                </button>
              ))}
              <button className="btn btn-gold text-sm flex-1" onClick={() => (run(withdraw(player, bankSel, 'all')), setBankSel(null))}>
                All
              </button>
            </div>
          </div>
        )}
        <div className="mt-2 text-[11px] font-mono text-parch-dim">Bank value: {fmtNum(bankValue)} gp</div>
      </Panel>
    </div>
  );
}
