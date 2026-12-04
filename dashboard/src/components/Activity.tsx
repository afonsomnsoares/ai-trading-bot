import { useEffect, useRef, useState } from 'react';
import type { ActivityItem, ActivityKind } from '../types';

const kindStyle: Record<ActivityKind, { tag: string; className: string; chip: string }> = {
  filtered: { tag: 'Kill', className: 'text-down', chip: 'bg-down/15 text-down' },
  scored: { tag: 'Score', className: 'text-cyan', chip: 'bg-cyan/15 text-cyan' },
  traded: { tag: 'Fill', className: 'text-up', chip: 'bg-up/15 text-up' },
  skipped: { tag: 'Skip', className: 'text-faint', chip: 'bg-white/8 text-faint' },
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
    <section id="feed" className="scroll-mt-20 rounded-xl border border-white/8 bg-panel">
      <header className="flex items-center justify-between px-4 py-3">
        <h2 className="flex items-center gap-2 text-[11px] font-medium tracking-[0.16em] text-faint uppercase">
          Activity feed
          <span className={`h-1.5 w-1.5 rounded-full ${live ? 'bg-up' : 'bg-faint'}`} />
          <span className={live ? 'text-up' : 'text-faint'}>{live ? 'Live' : 'Idle'}</span>
        </h2>
        <span className="font-mono text-[11px] text-faint">{events.length}</span>
      </header>
      {events.length === 0 ? (
        <p className="border-t border-white/6 px-4 py-8 text-sm text-muted">No prints yet.</p>
      ) : (
        <ol className="feed-scroll border-t border-white/6">
          {events.map((event) => {
            const look = paint(event);
            return (
              <li key={event.id} className={`flex items-start gap-3 border-b border-white/6 px-4 py-3 last:border-b-0 ${hot.has(event.id) ? 'bg-cyan/5' : ''}`}>
                <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${look.chip}`}>
                  {look.tag.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium text-ink">{event.title}</span>
                    <time className="shrink-0 font-mono text-[11px] text-faint tabular-nums">{clock(event.at)}</time>
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-muted">
                    <span className={`mr-2 font-medium tracking-wide uppercase ${look.className}`}>{look.tag}</span>
                    {event.detail}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function paint(event: ActivityItem): { tag: string; className: string; chip: string } {
  if (event.kind !== 'traded') return kindStyle[event.kind];
  const detail = event.detail.toLowerCase();
  if (detail.includes('sell')) return { tag: 'Sell', className: 'text-muted', chip: 'bg-white/8 text-muted' };
  if (detail.includes('buy')) return { tag: 'Buy', className: 'text-up', chip: 'bg-up/15 text-up' };
  return kindStyle.traded;
}

function clock(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '--';
  return new Date(at).toLocaleTimeString('en-GB', { hour12: false });
}
