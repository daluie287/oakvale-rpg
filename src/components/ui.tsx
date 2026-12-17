import type { ReactNode } from 'react';
import { UiIcon } from './Icons.tsx';

export function Panel({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel p-3 ${className}`}>
      {(title || right) && (
        <div className="flex items-center justify-between mb-2 gap-2">
          {title && <h2 className="title-gold text-base font-bold">{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Bar({ value, max, color = '#36b53a', back = '#b83227', height = 10, label }: { value: number; max: number; color?: string; back?: string; height?: number; label?: ReactNode }) {
  const pct = Math.max(0, Math.min(100, (value / Math.max(1, max)) * 100));
  return (
    <div className="relative w-full border border-black rounded-sm overflow-hidden" style={{ height, background: back }}>
      <div className="h-full transition-[width] duration-200" style={{ width: `${pct}%`, background: color }} />
      {label !== undefined && (
        <div className="absolute inset-0 flex items-center justify-center text-[10px] font-mono font-bold text-white" style={{ textShadow: '1px 1px 0 #000' }}>
          {label}
        </div>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-2 pb-safe" onClick={onClose}>
      <div className="panel w-full max-w-md max-h-[88vh] overflow-y-auto scroll-thin p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="title-gold text-lg font-bold">{title}</h2>
          <button className="w-11 h-11 flex items-center justify-center text-parch-dim" onClick={onClose} aria-label="Close">
            <UiIcon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: ReactNode }) {
  return (
    <button className={`btn flex items-center gap-2 text-sm ${on ? 'btn-active' : ''}`} onClick={() => onChange(!on)} aria-pressed={on}>
      <span className={`inline-block w-3 h-3 rounded-full border border-black ${on ? 'bg-heal' : 'bg-[#555]'}`} />
      {label}
    </button>
  );
}
