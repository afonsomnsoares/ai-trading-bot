export type DeskMode = 'paper' | 'live';
export type DeskControl = 'running' | 'paused' | 'killed';
export type ActivityKind = 'filtered' | 'scored' | 'traded' | 'skipped';
export type AgentId = 'scout' | 'filter' | 'analyst' | 'risk' | 'executor' | 'logger';
export type AgentState = 'idle' | 'working' | 'blocked';

export interface ActivityItem {
  id: string;
  at: string;
  kind: ActivityKind;
  title: string;
  detail: string;
}

export interface AgentCard {
  id: AgentId;
  name: string;
  state: AgentState;
  lastAction: string;
  lastAt: string | null;
}

export interface OpenPositionRow {
  mint: string;
  symbol: string;
  entryPriceUsd: number;
  sizeSol: number;
  pnlSol: number | null;
  pnlPct: number | null;
  stopLossPct: number;
}

export interface ClosedTradeRow {
  id: string;
  at: string;
  symbol: string;
  sizeSol: number;
  pnlSol: number | null;
}

export interface SummaryMetrics {
  winRate: number | null;
  avgWinSol: number | null;
  avgLossSol: number | null;
  tradesToday: number;
  openRiskPct: number | null;
}

/** JSON from GET /api/desk. Sample data uses the same shape. */
export interface DeskSnapshot {
  mode: DeskMode;
  control: DeskControl;
  equitySol: number | null;
  dailyPnlSol: number | null;
  equityBasis: 'mark' | 'cash' | 'cost';
  /** Marked equity samples from the trading loop. Empty until a tick prices the book. */
  equityHistory?: Array<{ at: string; equitySol: number }>;
  agents: AgentCard[];
  events: ActivityItem[];
  positions: OpenPositionRow[];
  closed: ClosedTradeRow[];
  metrics: SummaryMetrics;
  killSummary?: Array<{ rule: string; count: number }>;
  sourceHealth?: Array<{ source: string; ok: boolean; detail: string }>;
  pending?: Array<{ mint: string; symbol: string; kind: 'unsigned' | 'confirming'; signature?: string }>;
  profile?: 'conservative' | 'balanced' | 'early';
  onKill?: 'freeze' | 'stops' | 'flatten';
  updatedAt: string;
}

export type ControlAction = 'pause' | 'resume' | 'kill';
