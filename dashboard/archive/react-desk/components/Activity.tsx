import { useEffect, useRef, useState } from 'react';
import type { ActivityItem, ActivityKind } from '../types';

const kindStyle: Record<ActivityKind, { tag: string; className: string }> = {
  filtered: { tag: 'Kill', className: 'border-stop text-down' },
  scored: { tag: 'Score', className: 'border-ink' },
  traded: { tag: 'Fill', className: 'border-up text-up' },
  skipped: { tag: 'Skip', className: 'border-line text-muted' },
};

export function Activity({ events, live }: { events: ActivityItem[]; live: boolean }) {
  const known = useRef<Set<string> | null>(null);
  const [hot, setHot] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const ids = events.map((event) => event.id);
    if (known.current === null) {
      known.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !known.current?.has(id));
    for (const id of ids) known.current.add(id);
    if (fresh.length === 0) return;
    setHot(new Set(fresh));
    const timer = setTimeout(() => setHot(new Set()), 1200);
    return () => clearTimeout(timer);
  }, [events]);

  return (
    <section id="feed" className="panel p-5">
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          Activity
          <span className={`h-2 w-2 ${live ? 'bg-up' : 'bg-line'}`} />
          <span className={`text-xs font-medium tracking-[0.12em] uppercase ${live ? 'text-up' : 'text-muted'}`}>{live ? 'Live' : 'Idle'}</span>
        </h2>
        <span className="font-mono text-xs text-muted tabular-nums">{events.length}</span>
      </header>
      {events.length === 0 ? (
        <p className="mt-3 border-t border-line py-3 text-sm text-muted">No prints yet.</p>
      ) : (
        <ol className="mt-3 max-h-[440px] overflow-y-auto border-t border-line">
          {events.map((event) => {
            const look = paint(event);
            return (
              <li key={event.id} className={`grid grid-cols-[4.5rem_4.5rem_minmax(0,1fr)] gap-3 border-b border-line py-2.5 text-sm last:border-0 ${hot.has(event.id) ? 'bg-mark/40' : ''}`}>
                <time className="font-mono text-xs text-muted tabular-nums">{clock(event.at)}</time>
                <span className={`h-fit rounded-full border px-2 py-0.5 text-center text-[11px] font-bold tracking-wide ${look.className}`}>{look.tag}</span>
                <div className="min-w-0">
                  <div className="font-semibold">{event.title}</div>
                  <p className="text-muted">{event.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function paint(event: ActivityItem): { tag: string; className: string } {
  if (event.kind !== 'traded') return kindStyle[event.kind];
  const detail = event.detail.toLowerCase();
  if (detail.includes('sell')) return { tag: 'Sell', className: 'border-ink' };
  if (detail.includes('buy')) return { tag: 'Buy', className: 'border-ink bg-mark text-[#1c1504]' };
  return kindStyle.traded;
}

function clock(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '--';
  return new Date(at).toLocaleTimeString('en-GB', { hour12: false });
}
