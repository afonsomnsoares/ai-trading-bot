import { timeAgo } from '../format';
import type { AgentCard, AgentId, AgentState, DeskControl } from '../types';

const liveLabel: Record<AgentId, string> = {
  scout: 'Scanning',
  filter: 'Filtering',
  analyst: 'Scoring',
  risk: 'Sizing',
  executor: 'Executing',
  logger: 'Logging',
};

const role: Record<AgentId, string> = {
  scout: 'Discovery',
  filter: 'Mint checks',
  analyst: 'Score',
  risk: 'Sizing',
  executor: 'Fills',
  logger: 'Journal',
};

const tint: Record<AgentId, string> = {
  scout: 'bg-cyan/15 text-cyan',
  filter: 'bg-up/15 text-up',
  analyst: 'bg-[#7c6bff]/15 text-[#b3a6ff]',
  risk: 'bg-[#f5b942]/15 text-[#f5b942]',
  executor: 'bg-up/15 text-up',
  logger: 'bg-white/8 text-muted',
};

export function Agents({ agents, control, now }: { agents: AgentCard[]; control: DeskControl; now: number }) {
  const hot = agents.filter((agent) => control !== 'killed' && agent.state === 'working').length;

  return (
    <section id="agents" className="scroll-mt-20 rounded-xl border border-white/8 bg-panel">
      <header className="flex items-center justify-between px-4 py-3">
        <h2 className="text-[11px] font-medium tracking-[0.16em] text-faint uppercase">Agent status</h2>
        <span className="font-mono text-[11px] text-faint">{control === 'killed' ? 'Vetoed' : `${hot} active`}</span>
      </header>
      <ul className="border-t border-white/6">
        {agents.map((agent) => (
          <AgentRow key={agent.id} agent={agent} control={control} now={now} />
        ))}
      </ul>
    </section>
  );
}

function AgentRow({ agent, control, now }: { agent: AgentCard; control: DeskControl; now: number }) {
  const state: AgentState = control === 'killed' ? 'blocked' : agent.state;
  const status = statusOf(agent, state);
  return (
    <li className="flex items-center gap-3 border-b border-white/6 px-4 py-3 last:border-b-0">
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tint[agent.id]}`}>
        <AgentGlyph id={agent.id} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink">{agent.name}</div>
        <div className="truncate text-[12px] text-faint" title={agent.lastAction}>
          {role[agent.id]} · {agent.lastAction}
        </div>
      </div>
      <div className="text-right">
        <div className={`text-[11px] font-semibold tracking-wide ${status.className}`}>{status.label}</div>
        <div className="mt-0.5 font-mono text-[10px] text-faint">{timeAgo(agent.lastAt, now)}</div>
      </div>
    </li>
  );
}

function statusOf(agent: AgentCard, state: AgentState): { label: string; className: string } {
  if (state === 'blocked') return { label: 'VETOED', className: 'text-down' };
  if (state === 'working') return { label: liveLabel[agent.id].toUpperCase(), className: 'text-up' };
  if (agent.id === 'executor' && /fill|filled|broadcast/i.test(agent.lastAction)) {
    return { label: 'EXECUTED', className: 'text-up' };
  }
  if (agent.id === 'filter' && /killed/i.test(agent.lastAction)) {
    return { label: 'KILLED', className: 'text-down' };
  }
  return { label: 'STANDBY', className: 'text-faint' };
}

function AgentGlyph({ id }: { id: AgentId }) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true } as const;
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
