import { UiIcon } from './Icons.tsx';

export type TabId = 'world' | 'skills' | 'bag' | 'gear' | 'party';

const TABS: { id: TabId; label: string; icon: 'sword' | 'skills' | 'bag' | 'gear' | 'party' }[] = [
  { id: 'world', label: 'World', icon: 'sword' },
  { id: 'skills', label: 'Skills', icon: 'skills' },
  { id: 'bag', label: 'Bag & Bank', icon: 'bag' },
  { id: 'gear', label: 'Gear & Shop', icon: 'gear' },
  { id: 'party', label: 'Party Quest', icon: 'party' },
];

export default function TabBar({ tab, onTab, badges }: { tab: TabId; onTab: (t: TabId) => void; badges?: Partial<Record<TabId, string>> }) {
  return (
    <nav className="fixed bottom-0 inset-x-0 z-30 bg-[#211c17]/97 border-t-2 border-edge pb-safe pl-safe pr-safe">
      <div className="grid grid-cols-5 max-w-2xl mx-auto">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`relative flex flex-col items-center justify-center min-h-[56px] gap-0.5 text-[10px] leading-tight ${tab === t.id ? 'text-gold bg-gold/10' : 'text-parch-dim'}`}
            onClick={() => onTab(t.id)}
            aria-current={tab === t.id ? 'page' : undefined}
          >
            {tab === t.id && <span className="absolute top-0 inset-x-3 h-0.5 bg-gold rounded" />}
            <UiIcon name={t.icon} size={22} />
            <span className="text-center px-0.5">{t.label}</span>
            {badges?.[t.id] && <span className="absolute top-1 right-2 min-w-4 h-4 px-1 rounded-full bg-crimson text-white text-[9px] font-mono flex items-center justify-center">{badges[t.id]}</span>}
          </button>
        ))}
      </div>
    </nav>
  );
}
