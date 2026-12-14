import type { ControlAction, DeskSnapshot } from '../types';

export function sampleDesk(now: number): DeskSnapshot {
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  return {
    mode: 'paper',
    control: 'running',
    profile: 'conservative',
    onKill: 'freeze',
    equitySol: 10.18,
    dailyPnlSol: 0.18,
    equityBasis: 'cost',
    equityHistory: [],
    updatedAt: new Date(now).toISOString(),
    agents: [
      { id: 'scout', name: 'Scout', state: 'idle', lastAction: 'Listed 6 mints', lastAt: at(2) },
      { id: 'filter', name: 'Filter', state: 'working', lastAction: 'Killed NOVA', lastAt: at(0.05) },
      { id: 'analyst', name: 'Analyst', state: 'idle', lastAction: 'Scored KEPT 74', lastAt: at(6) },
      { id: 'risk', name: 'Risk', state: 'idle', lastAction: 'Approved KEPT', lastAt: at(6) },
      { id: 'executor', name: 'Executor', state: 'idle', lastAction: 'filled KEPT', lastAt: at(6) },
      { id: 'logger', name: 'Logger', state: 'idle', lastAction: 'Recorded filter', lastAt: at(0.05) },
    ],
    events: [
      { id: '1', at: at(0.05), kind: 'filtered', title: 'NOVA', detail: 'Mint authority still active.' },
      { id: '2', at: at(1), kind: 'filtered', title: 'RIBS', detail: 'Top 10 hold 41%, above the 30% cap.' },
      { id: '3', at: at(3), kind: 'skipped', title: 'DUST', detail: 'Score 61 is below 70.' },
      { id: '4', at: at(6), kind: 'traded', title: 'KEPT', detail: 'Paper buy filled. 0.25 SOL.' },
      { id: '5', at: at(6.2), kind: 'scored', title: 'KEPT', detail: 'Score 74.2. Risk approved the buy.' },
      { id: '6', at: at(18), kind: 'traded', title: 'HALO', detail: 'Paper sell filled. Trail gave back 12%.' },
      { id: '7', at: at(40), kind: 'filtered', title: 'MINTY', detail: 'No evidence the LP is burned or locked.' },
      { id: '8', at: at(55), kind: 'skipped', title: 'Scout', detail: 'Listed 6 mints. Pump.fun did not answer.' },
    ],
    positions: [
      {
        mint: 'KeptMint1111111111111111111111111111111111',
        symbol: 'KEPT',
        entryPriceUsd: 0.0042,
        sizeSol: 0.25,
        pnlSol: 0.04,
        pnlPct: 16,
        stopLossPct: 15,
      },
      {
        mint: 'BoltMint1111111111111111111111111111111111',
        symbol: 'BOLT',
        entryPriceUsd: 0.00084,
        sizeSol: 0.2,
        pnlSol: -0.03,
        pnlPct: -15,
        stopLossPct: 15,
      },
    ],
    closed: [
      { id: 'c1', at: at(18), symbol: 'HALO', sizeSol: 0.25, pnlSol: 0.21 },
      { id: 'c2', at: at(140), symbol: 'ORBIT', sizeSol: 0.2, pnlSol: -0.08 },
      { id: 'c3', at: at(300), symbol: 'LARK', sizeSol: 0.25, pnlSol: 0.11 },
    ],
    metrics: {
      winRate: 67,
      avgWinSol: 0.16,
      avgLossSol: -0.08,
      tradesToday: 4,
      openRiskPct: 2.5,
    },
    killSummary: [
      { rule: 'lp_burned_or_locked', count: 3 },
      { rule: 'mint_authority_revoked', count: 2 },
    ],
    sourceHealth: [{ source: 'pumpfun', ok: false, detail: 'HTTP 404. Jupiter recent-token fallback is the live path.' }],
    pending: [{ mint: 'PendingMint1111111111111111111111111111111', symbol: 'WAIT', kind: 'confirming', signature: '5igExample' }],
  };
}

const IDLE = [
  { id: 'scout', name: 'Scout' },
  { id: 'filter', name: 'Filter' },
  { id: 'analyst', name: 'Analyst' },
  { id: 'risk', name: 'Risk' },
  { id: 'executor', name: 'Executor' },
  { id: 'logger', name: 'Logger' },
] as const;

/** Blank book shown until the status process answers. It is not a sample portfolio. */
export function emptyDesk(now = Date.now()): DeskSnapshot {
  return {
    mode: 'paper',
    control: 'running',
    equitySol: null,
    dailyPnlSol: null,
    equityBasis: 'cash',
    equityHistory: [],
    updatedAt: new Date(now).toISOString(),
    agents: IDLE.map((agent) => ({
      ...agent,
      state: 'idle' as const,
      lastAction: 'Waiting for the desk',
      lastAt: null,
    })),
    events: [],
    positions: [],
    closed: [],
    metrics: {
      winRate: null,
      avgWinSol: null,
      avgLossSol: null,
      tradesToday: 0,
      openRiskPct: null,
    },
  };
}

export function applySampleControl(snapshot: DeskSnapshot, action: ControlAction): DeskSnapshot {
  if (action === 'kill') return { ...snapshot, control: 'killed' };
  if (action === 'pause') return { ...snapshot, control: 'paused' };
  return { ...snapshot, control: 'running' };
}
