import type { DeskFeed } from '../data/useDesk';
import type { DeskControl, DeskMode } from '../types';

const NAV = [
  { id: 'overview', label: 'Overview', icon: 'grid' },
  { id: 'agents', label: 'Agents', icon: 'users' },
  { id: 'book', label: 'Positions', icon: 'layers' },
  { id: 'feed', label: 'Activity', icon: 'pulse' },
] as const;

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <Mark />
      {compact ? null : (
        <span className="hidden leading-none sm:block">
          <span className="block text-[13px] font-semibold tracking-[0.14em] text-ink">AI TRADING BOT</span>
          <span className="mt-1 block text-[10px] tracking-[0.16em] text-faint uppercase">Solana desk</span>
        </span>
      )}
    </span>
  );
}

export function Mark() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden className="shrink-0">
      <path d="M14 3.2 25 24.2h-4.3L14 11.4 7.3 24.2H3L14 3.2Z" fill="#2ec8e8" />
      <path d="M10.2 18.6h7.6" stroke="#071018" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Sidebar({
  active,
  mode,
  control,
  feed,
  activeAgents,
  agentCount,
  onNavigate,
}: {
  active: string;
  mode: DeskMode;
  control: DeskControl;
  feed: DeskFeed;
  activeAgents: number;
  agentCount: number;
  onNavigate: (id: string) => void;
}) {
  const healthy = control === 'running';
  return (
    <aside className="sticky top-16 hidden h-[calc(100vh-4rem)] w-[228px] self-start flex-col border-r border-white/6 bg-void px-3 py-4 lg:flex">
      <nav className="flex flex-col gap-1">
        {NAV.map((item) => (
          <NavButton key={item.id} {...item} active={active === item.id} onNavigate={onNavigate} />
        ))}
      </nav>
      <div className="mt-auto rounded-xl border border-white/8 bg-panel p-3">
        <div className="text-[10px] tracking-[0.16em] text-faint uppercase">System status</div>
        <div className="mt-2 flex items-center gap-2 text-sm text-ink">
          <span className={`h-1.5 w-1.5 rounded-full ${healthy ? 'bg-up' : control === 'killed' ? 'bg-down' : 'bg-faint'}`} />
          {healthy ? 'All systems operational' : control === 'paused' ? 'Desk paused' : 'Kill switch on'}
        </div>
        <dl className="mt-3 space-y-1.5 text-[12px]">
          <StatusRow label="Mode" value={mode === 'live' ? 'Live' : 'Paper'} />
          <StatusRow label="Feed" value={feed === 'sample' ? 'Sample' : feed === 'wired' ? 'Wired' : 'Offline'} />
          <StatusRow label="Agents active" value={`${activeAgents} / ${agentCount}`} />
        </dl>
      </div>
      <div className="mt-3 flex items-center gap-2.5 rounded-xl border border-white/8 bg-panel px-3 py-2.5">
        <Mark />
        <div className="min-w-0">
          <div className="text-[13px] font-medium leading-tight text-ink">AI Trading Bot</div>
          <div className="mt-0.5 text-[11px] text-faint">Solana desk · {mode === 'live' ? 'Live' : 'Paper'}</div>
        </div>
      </div>
    </aside>
  );
}

export function MobileNav({ active, onNavigate }: { active: string; onNavigate: (id: string) => void }) {
  return (
    <nav className="flex gap-1 overflow-x-auto border-b border-white/6 px-3 py-2 lg:hidden">
      {NAV.map((item) => (
        <NavButton key={item.id} {...item} active={active === item.id} onNavigate={onNavigate} />
      ))}
    </nav>
  );
}

function NavButton({
  id,
  label,
  icon,
  active,
  onNavigate,
}: {
  id: string;
  label: string;
  icon: (typeof NAV)[number]['icon'];
  active: boolean;
  onNavigate: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm ${
        active ? 'bg-white/8 text-ink' : 'text-muted hover:bg-white/5 hover:text-ink'
      }`}
      onClick={() => onNavigate(id)}
    >
      <NavIcon name={icon} />
      {label}
    </button>
  );
}

function StatusRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-faint">{label}</dt>
      <dd className="font-mono text-ink tabular-nums">{value}</dd>
    </div>
  );
}

function NavIcon({ name }: { name: (typeof NAV)[number]['icon'] }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true } as const;
  if (name === 'grid') {
    return (
      <svg {...common}>
        <rect x="2" y="2" width="5" height="5" rx="1" />
        <rect x="9" y="2" width="5" height="5" rx="1" />
        <rect x="2" y="9" width="5" height="5" rx="1" />
        <rect x="9" y="9" width="5" height="5" rx="1" />
      </svg>
    );
  }
  if (name === 'users') {
    return (
      <svg {...common}>
        <circle cx="6" cy="5.5" r="2" />
        <path d="M2.5 13c.4-2 1.8-3 3.5-3s3.1 1 3.5 3" />
        <circle cx="11" cy="6" r="1.6" />
        <path d="M10.2 10.2c1.3-.2 2.4.3 3.3 1.6" />
      </svg>
    );
  }
  if (name === 'layers') {
    return (
      <svg {...common}>
        <path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5 8 2.5Z" />
        <path d="M2.5 8 8 11l5.5-3" />
        <path d="M2.5 10.5 8 13.5l5.5-3" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M2 8h2.2l1.6-3.2L8.2 11l1.5-3H14" />
    </svg>
  );
}

