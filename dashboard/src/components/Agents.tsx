import { timeAgo } from '../format';
import type { AgentCard, AgentId, AgentState, DeskControl } from '../types';

const role: Record<AgentId, string> = {
  scout: 'Finds new coins',
  filter: 'Hard checks. A fail is a kill',
  analyst: 'Scores what passed',
  risk: 'Only stage that can approve',
  executor: 'Paper fill or live swap',
  logger: 'Writes the journal',
};

const working: Record<AgentId, string> = {
  scout: 'Scanning',
  filter: 'Filtering',
  analyst: 'Scoring',
  risk: 'Sizing',
  executor: 'Executing',
  logger: 'Logging',
};

export function Agents({ agents, control, now }: { agents: AgentCard[]; control: DeskControl; now: number }) {
  return (
    <section id="agents" className="mt-8">
      <h2 className="text-[22px] font-semibold tracking-tight">Agents</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        These six run every tick. Risk is the only one that can approve a buy or a stop.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {agents.map((agent) => (
          <AgentCardView key={agent.id} agent={agent} control={control} now={now} />
        ))}
      </div>
    </section>
  );
}

function AgentCardView({ agent, control, now }: { agent: AgentCard; control: DeskControl; now: number }) {
  const state: AgentState = control === 'killed' ? 'blocked' : agent.state;
  const status = statusOf(agent, state);
  return (
    <article className="border border-ink px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex h-7 w-7 items-center justify-center border border-ink">
          <AgentGlyph id={agent.id} />
        </span>
        <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide ${status.className}`}>
          {state === 'working' ? <span className="agent-live h-1.5 w-1.5 bg-mark" /> : null}
          {status.label}
        </span>
      </div>
      <h3 className="mt-3 text-base font-semibold">{agent.name}</h3>
      <p className="mt-1 text-xs leading-snug text-muted">{role[agent.id]}</p>
      <p className="mt-3 text-sm leading-snug" title={agent.lastAction}>
        {agent.lastAction}
      </p>
      <p className="mt-2 text-xs text-muted">{timeAgo(agent.lastAt, now)}</p>
    </article>
  );
}

function statusOf(agent: AgentCard, state: AgentState): { label: string; className: string } {
  if (state === 'blocked') return { label: 'Stopped', className: 'text-down' };
  if (state === 'working') return { label: working[agent.id], className: 'text-up' };
  if (agent.id === 'executor' && /fill|filled|broadcast/i.test(agent.lastAction)) {
    return { label: 'Filled', className: 'text-up' };
  }
  if (agent.id === 'filter' && /killed/i.test(agent.lastAction)) {
    return { label: 'Killed', className: 'text-down' };
  }
  return { label: 'Standby', className: 'text-muted' };
}

function AgentGlyph({ id }: { id: AgentId }) {
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true } as const;
  if (id === 'scout') {
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="3.2" />
        <path d="M10.2 10.2 13 13" />
      </svg>
    );
  }
  if (id === 'filter') {
    return (
      <svg {...common}>
        <path d="M3 3h10L9.2 8.2V12l-2.4 1.2V8.2L3 3Z" />
      </svg>
    );
  }
  if (id === 'analyst') {
    return (
      <svg {...common}>
        <path d="M2.5 11.5 6 7.5l2.2 2L13.5 3.5" />
        <path d="M10.5 3.5H13.5V6.5" />
      </svg>
    );
  }
  if (id === 'risk') {
    return (
      <svg {...common}>
        <path d="M8 2.2 13 4.2v4.1c0 3-2.1 4.6-5 5.7-2.9-1.1-5-2.7-5-5.7V4.2L8 2.2Z" />
      </svg>
    );
  }
  if (id === 'executor') {
    return (
      <svg {...common}>
        <path d="M9 2 4 9h3.2L6.5 14 12 7H8.8L9 2Z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M3 3.5h10v9H3z" />
      <path d="M5 6.5h6M5 9h4" />
    </svg>
  );
}
