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

const roleColor: Record<AgentId, string> = {
  scout: '#7eb6ff',
  filter: '#e8b323',
  analyst: '#c4b5fd',
  risk: '#ff5d5d',
  executor: '#3dcc8e',
  logger: '#f4f0e6',
};

const order: AgentId[] = ['scout', 'filter', 'analyst', 'risk', 'executor', 'logger'];
const ink = '#f4f0e6';
const amber = '#e8b323';
const paper = '#1c212c';

export function Agents({ agents, control, now }: { agents: AgentCard[]; control: DeskControl; now: number }) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const row = order.map((id) => byId.get(id)).filter((agent): agent is AgentCard => agent !== undefined);

  return (
    <section id="agents" className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-mark">One tick. Nobody skips a stage.</p>
      <h2 className="mt-1 text-lg font-semibold tracking-tight">The six</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">Six of the desk’s own. Risk is the only one that can say yes, and the only one that stays still.</p>
      <div className="mt-3 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 xl:grid xl:grid-cols-6 xl:overflow-visible xl:pb-0">
        {row.map((agent) => (
          <AgentCardView key={agent.id} agent={agent} control={control} now={now} />
        ))}
      </div>
    </section>
  );
}

function AgentCardView({ agent, control, now }: { agent: AgentCard; control: DeskControl; now: number }) {
  const state: AgentState = control === 'killed' ? 'blocked' : agent.state;
  const status = statusOf(agent, state);
  const live = state === 'working';
  const color = roleColor[agent.id];
  return (
    <article
      className={`panel flex w-[200px] min-w-[200px] shrink-0 snap-start flex-col items-center px-3 py-4 xl:w-auto xl:min-w-0 ${state === 'blocked' ? 'opacity-45' : ''}`}
      style={{ borderTop: `3px solid ${color}`, backgroundImage: `linear-gradient(180deg, ${color}29 0%, transparent 46%)` }}
    >
      <div className="flex w-full items-center justify-center rounded-2xl py-1" style={{ background: paper }}>
        <Creature id={agent.id} live={live} />
      </div>
      <span className={`mt-3 inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide ${status.className}`}>
        {live ? <span className="agent-live h-1.5 w-1.5 rounded-full bg-mark" /> : null}
        {status.label}
      </span>
      <h3 className="mt-2 text-base font-semibold" style={{ color }}>
        {agent.name}
      </h3>
      <p className="mt-1 min-h-8 text-center text-[11px] leading-snug text-muted">{role[agent.id]}</p>
      <p className="mt-2 w-full truncate text-center text-sm" title={agent.lastAction}>
        {agent.lastAction}
      </p>
      <p className="mt-1 text-[11px] text-muted">{timeAgo(agent.lastAt, now)}</p>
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

function Creature({ id, live }: { id: AgentId; live: boolean }) {
  const motion = id === 'risk' ? '' : live ? 'creature-work' : 'creature-idle';
  return (
    <svg viewBox="0 0 120 120" className={`h-28 w-28 ${motion}`} aria-hidden>
      {id === 'scout' ? <Scout live={live} /> : null}
      {id === 'filter' ? <Filter live={live} /> : null}
      {id === 'analyst' ? <Analyst /> : null}
      {id === 'risk' ? <Risk /> : null}
      {id === 'executor' ? <Executor live={live} /> : null}
      {id === 'logger' ? <Logger /> : null}
    </svg>
  );
}

function Scout({ live }: { live: boolean }) {
  return (
    <g>
      <path d="M14 64 36 54 36 74Z" fill={ink} />
      <ellipse cx="58" cy="64" rx="24" ry="15" fill={ink} />
      <path className={live ? 'wing' : undefined} d="M46 60 74 28 80 62Z" fill={ink} />
      <circle cx="84" cy="54" r="14" fill={ink} />
      <polygon points="96,50 114,57 96,64" fill={amber} />
      <circle cx="88" cy="51" r="2.4" fill={paper} />
    </g>
  );
}

function Filter({ live }: { live: boolean }) {
  return (
    <g>
      <ellipse cx="60" cy="74" rx="26" ry="16" fill={ink} />
      <path d="M46 62 V42" stroke={ink} strokeWidth="3" strokeLinecap="round" />
      <path d="M74 62 V42" stroke={ink} strokeWidth="3" strokeLinecap="round" />
      <circle cx="46" cy="38" r="5" fill={ink} />
      <circle cx="74" cy="38" r="5" fill={ink} />
      <circle cx="45" cy="37" r="1.4" fill={paper} />
      <circle cx="73" cy="37" r="1.4" fill={paper} />
      <path d="M34 72c-16-6-18-24-6-30 8 8 10 18 8 28Z" fill={ink} />
      <path className={live ? 'claw' : undefined} d="M86 70c16-8 22-26 8-32-10 10-12 22-8 32Z" fill={amber} />
    </g>
  );
}

function Analyst() {
  return (
    <g>
      <ellipse cx="60" cy="78" rx="26" ry="22" fill={ink} />
      <circle cx="60" cy="48" r="20" fill={ink} />
      <polygon points="44,36 50,16 56,36" fill={ink} />
      <polygon points="76,36 70,16 64,36" fill={ink} />
      <circle cx="52" cy="50" r="6" fill={paper} />
      <circle cx="52" cy="50" r="2.4" fill={ink} />
      <circle cx="70" cy="50" r="7" fill="none" stroke={amber} strokeWidth="2.6" />
      <circle cx="70" cy="50" r="2.4" fill={paper} />
      <path d="M54 62h12" stroke={paper} strokeWidth="2" strokeLinecap="round" />
    </g>
  );
}

function Risk() {
  return (
    <g>
      <ellipse cx="52" cy="74" rx="30" ry="18" fill={ink} />
      <circle cx="84" cy="60" r="16" fill={ink} />
      <polygon points="96,54 116,44 98,64" fill={amber} />
      <rect x="28" y="86" width="8" height="16" rx="2" fill={ink} />
      <rect x="44" y="88" width="8" height="16" rx="2" fill={ink} />
      <rect x="60" y="86" width="8" height="16" rx="2" fill={ink} />
      <circle cx="90" cy="58" r="2.2" fill={paper} />
    </g>
  );
}

function Executor({ live }: { live: boolean }) {
  return (
    <g className={live ? 'run' : undefined}>
      <ellipse cx="46" cy="78" rx="12" ry="10" fill={ink} />
      <ellipse cx="68" cy="70" rx="26" ry="13" fill={ink} />
      <ellipse cx="86" cy="42" rx="5" ry="16" transform="rotate(-18 86 42)" fill={ink} />
      <ellipse cx="96" cy="38" rx="5" ry="16" transform="rotate(12 96 38)" fill={amber} />
      <circle cx="78" cy="62" r="2.2" fill={paper} />
      <polygon points="92,66 108,70 92,74" fill={ink} />
    </g>
  );
}

function Logger() {
  return (
    <g>
      <ellipse cx="46" cy="82" rx="24" ry="10" fill={ink} />
      <path d="M64 78c8 0 10-16 4-20" stroke={ink} strokeWidth="3" strokeLinecap="round" fill="none" />
      <circle cx="66" cy="54" r="2" fill={ink} />
      <g className="shell">
        <circle cx="74" cy="58" r="20" fill={ink} />
        <circle cx="74" cy="58" r="12" fill="none" stroke={paper} strokeWidth="2" />
        <circle cx="74" cy="58" r="5" fill={amber} />
      </g>
    </g>
  );
}
