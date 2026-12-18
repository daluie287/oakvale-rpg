import { useState } from 'react';
import { buy, equip, sell, SHOP_STOCK, unequip, unmetRequirement } from '../../engine/economy.ts';
import { EQUIP_SLOTS, getItem, sellPrice, TIER_INFO, type EquipSlot } from '../../engine/items.ts';
import { gearBonuses, type Player } from '../../engine/player.ts';
import { SKILL_NAMES } from '../../engine/xp.ts';
import { maxHit, playerMelee } from '../../engine/combat.ts';
import type { GameApi } from '../../game/useGameState.ts';
import { fmtNum } from '../../lib/format.ts';
import { useSlotSelection } from '../../lib/selection.ts';
import { CoinsIcon, ItemIcon } from '../Icons.tsx';
import { EquipButton, ItemActionSheet, ItemDetails } from '../ItemActionSheet.tsx';
import { Panel } from '../ui.tsx';
import { InventoryGrid } from './BagBankTab.tsx';

type ShopCat = 'food' | 'weapon' | 'magic' | 'ranged' | 'armour' | 'tools';
const SHOP_CATS: { id: ShopCat; label: string }[] = [
  { id: 'tools', label: 'Pickaxes' },
  { id: 'weapon', label: 'Weapons' },
  { id: 'magic', label: 'Staves' },
  { id: 'ranged', label: 'Bows' },
  { id: 'armour', label: 'Armour' },
  { id: 'food', label: 'Food' },
];

const SLOT_LABEL: Record<EquipSlot, string> = { weapon: 'Weapon', shield: 'Shield', helm: 'Helm', body: 'Body', legs: 'Legs', accessory: 'Accessory' };

export default function GearShopTab({ game }: { game: GameApi }) {
  const { player } = game;
  const [shopCat, setShopCat] = useState<ShopCat>('tools');
  // Pinned to the item id: if background activity changes the slot, the sheet closes.
  const [sellSelection, setSellSel] = useSlotSelection(player.inventory);
  const sellSel = sellSelection?.index ?? null;
  const run = (r: { player: Player; ok: boolean; message: string }) => {
    if (r.ok) game.setPlayer(r.player);
    game.toast(r.message, r.ok ? 'good' : 'bad');
  };
  const b = gearBonuses(player);
  const stock = SHOP_STOCK.filter((e) => {
    const d = getItem(e.id);
    if (shopCat === 'food') return d.kind === 'food';
    if (shopCat === 'tools') return d.kind === 'tool';
    if (shopCat === 'magic') return d.icon === 'staff';
    if (shopCat === 'ranged') return d.weaponStyle === 'ranged';
    if (shopCat === 'weapon') return (d.slot === 'weapon' || d.slot === 'shield') && d.icon !== 'staff' && d.weaponStyle !== 'ranged';
    return d.slot === 'helm' || d.slot === 'body' || d.slot === 'legs';
  });
  const sellSlot = sellSel !== null ? player.inventory[sellSel] : null;

  return (
    <div className="flex flex-col gap-2">
      <Panel title="Equipment">
        <div className="grid grid-cols-3 gap-1.5">
          {EQUIP_SLOTS.map((slot) => {
            const id = player.equipment[slot];
            const d = id ? getItem(id) : null;
            return (
              <button
                key={slot}
                className="slot aspect-auto! flex flex-col items-center justify-center p-1 min-h-[72px]"
                onClick={() =>
                  id
                    ? run(unequip(player, slot))
                    : game.toast(`No ${SLOT_LABEL[slot].toLowerCase()} equipped. Tap gear in your Bag (or under Sell items below) and press Equip.`)
                }
                aria-label={d ? `Unequip ${d.name}` : `${SLOT_LABEL[slot]} slot empty`}
              >
                {d ? <ItemIcon id={d.id} size={34} /> : <span className="w-[34px] h-[34px] opacity-20 border border-dashed border-parch-dim rounded" />}
                <span className="text-[9px] text-parch-dim mt-0.5 leading-tight text-center">{d ? d.name.replace(' Kiteshield', ' Kite') : SLOT_LABEL[slot]}</span>
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-4 gap-1 mt-2 text-center font-mono text-xs">
          <div className="slot aspect-auto! p-1">
            <div className="text-parch-dim text-[10px]">Attack</div>+{b.att}
          </div>
          <div className="slot aspect-auto! p-1">
            <div className="text-parch-dim text-[10px]">Strength</div>+{b.str}
          </div>
          <div className="slot aspect-auto! p-1">
            <div className="text-parch-dim text-[10px]">Defence</div>+{b.def}
          </div>
          <div className="slot aspect-auto! p-1">
            <div className="text-parch-dim text-[10px]">Max hit</div>
            {maxHit(playerMelee(player))}
          </div>
        </div>
        <p className="text-[10px] text-parch-dim mt-1.5">
          Tiers: {Object.values(TIER_INFO).map((t) => `${t.name} ${t.level}`).join(' → ')}. Tap a slot to unequip. To equip, tap gear in your Bag (or under Sell items) and press Equip.
        </p>
      </Panel>

      <Panel
        title="Oakvale General Store & Smithy"
        right={
          <span className="flex items-center gap-1 text-gold font-mono text-sm">
            <CoinsIcon size={16} /> {fmtNum(player.gp)}
          </span>
        }
      >
        <div className="grid grid-cols-3 gap-1 mb-2">
          {SHOP_CATS.map((c) => (
            <button key={c.id} className={`btn text-[11px] px-0.5 ${shopCat === c.id ? 'btn-active' : ''}`} onClick={() => setShopCat(c.id)} aria-pressed={shopCat === c.id}>
              {c.label}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-1">
          {stock.map((e) => {
            const d = getItem(e.id);
            const unmet = unmetRequirement(player, d.id);
            const afford = player.gp >= e.price;
            return (
              <div key={e.id} className={`flex items-center gap-2 p-1 rounded bg-black/20 border ${unmet ? 'border-crimson/50' : 'border-edge/60'}`}>
                <ItemIcon id={d.id} size={32} />
                <div className="flex-1 min-w-0">
                  <div className="text-sm truncate">{d.name}</div>
                  {unmet && (
                    <span className="req-badge" data-testid="req-badge">
                      Requires {SKILL_NAMES[unmet.skill]} Lv {unmet.level}
                    </span>
                  )}
                  <div className="text-[10px] font-mono text-parch-dim">
                    {d.bonuses ? `A+${d.bonuses.att} S+${d.bonuses.str} D+${d.bonuses.def} · ` : d.heal ? `Heals ${d.heal} · ` : d.speed ? `${d.speed}x mining speed · ` : ''}
                    {d.rangedBonus ? (
                      <span className="block text-[#b8d88a]" data-testid="shop-ranged">
                        Ranged +{d.rangedBonus}
                      </span>
                    ) : null}
                    {(d.magicBonus || d.manaBonus) && (
                      <span className="block text-[#a9b8ff]" data-testid="shop-magic">
                        Magic +{d.magicBonus ?? 0} · Mana +{d.manaBonus ?? 0}
                      </span>
                    )}
                    {d.req && !unmet && (
                      <span className="text-heal">
                        {SKILL_NAMES[d.req.skill]} Lv {d.req.level} ✓
                      </span>
                    )}
                  </div>
                </div>
                <span className={`font-mono text-xs ${afford ? 'text-gold' : 'text-crimson'}`}>{fmtNum(e.price)}</span>
                <button className="btn btn-gold text-xs px-2.5" disabled={!afford} onClick={() => run(buy(player, e.id, 1))}>
                  Buy
                </button>
                {d.kind === 'food' && (
                  <button className="btn text-xs px-2" disabled={!afford} onClick={() => run(buy(player, e.id, 5))}>
                    ×5
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel title="Sell items" right={<span className="text-[10px] text-parch-dim">store pays 50% value</span>}>
        <InventoryGrid game={game} selected={sellSel} onSelect={setSellSel} />
        <p className="text-[10px] text-parch-dim mt-1.5">Tap an item to sell it — or equip gear straight from here.</p>
      </Panel>

      {sellSlot && sellSel !== null && (
        <ItemActionSheet
          key={`sell-${sellSel}-${sellSlot.id}`}
          id={sellSlot.id}
          qty={sellSlot.qty}
          subtitle={
            <>
              Store pays <span className="text-gold font-mono">{fmtNum(sellPrice(sellSlot.id))} gp</span> each
            </>
          }
          onClose={() => setSellSel(null)}
        >
          <ItemDetails id={sellSlot.id} player={player} />
          <div className="grid grid-cols-3 gap-1.5">
            {getItem(sellSlot.id).slot && <EquipButton id={sellSlot.id} player={player} onEquip={() => (run(equip(player, sellSel)), setSellSel(null))} />}
            <button className="btn text-sm" onClick={() => (run(sell(player, sellSel, 1)), setSellSel(null))}>
              Sell 1
            </button>
            <button className="btn btn-gold text-sm" onClick={() => (run(sell(player, sellSel, 'all')), setSellSel(null))}>
              Sell All
            </button>
          </div>
        </ItemActionSheet>
      )}
    </div>
  );
}