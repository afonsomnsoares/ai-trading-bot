import type { PortfolioState } from './types.js';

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
  mint?: string;
  agent?: string;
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
  openedAt: number;
  lastMarkPriceUsd: number | null;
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

export interface KillCount {
  rule: string;
  count: number;
}

export interface SourceHealth {
  source: string;
  ok: boolean;
  detail: string;
  latencyMs?: number;
  /** Failures of this source over the last few scout lines, 0 to 1. */
  errorRate?: number;
  /** True when this source has been failing for at least the degraded window. */
  degraded?: boolean;
}

export interface PendingRow {
  mint: string;
  symbol: string;
  kind: 'unsigned' | 'confirming';
  signature?: string;
}

export interface DeskSnapshot {
  mode: DeskMode;
  control: DeskControl;
  equitySol: number | null;
  /** Day-start equity from the book. This is the dashed line. Null when there is no book. */
  startingEquitySol: number | null;
  dailyPnlSol: number | null;
  /** Mark when every open position has a last price. Otherwise cost, or cash when flat. */
  equityBasis: 'mark' | 'cost' | 'cash';
  /** One point per tick that produced a marked equity. Oldest first. */
  equityHistory: Array<{ at: string; equitySol: number }>;
  agents: AgentCard[];
  events: ActivityItem[];
  positions: OpenPositionRow[];
  closed: ClosedTradeRow[];
  metrics: SummaryMetrics;
  killSummary: KillCount[];
  sourceHealth: SourceHealth[];
  pending: PendingRow[];
  profile: 'conservative' | 'balanced' | 'early' | 'research';
  onKill: 'freeze' | 'stops' | 'flatten';
  debate: DebateLine[];
  annotations: DeskAnnotation[];
  updatedAt: string;
}

export interface DebateLine {
  agent: string;
  text: string;
}

export interface DeskAnnotation {
  at: string;
  label: string;
}

interface JournalLine {
  at?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

const AGENTS: Array<{ id: AgentId; name: string }> = [
  { id: 'scout', name: 'Scout' },
  { id: 'filter', name: 'Filter' },
  { id: 'analyst', name: 'Analyst' },
  { id: 'risk', name: 'Risk' },
  { id: 'executor', name: 'Executor' },
  { id: 'logger', name: 'Logger' },
];

const WORKING_MS = 12_000;

export function buildDeskSnapshot(input: {
  mode: DeskMode;
  control: DeskControl;
  portfolio: PortfolioState | null;
  journal: string;
  now: number;
  profile?: 'conservative' | 'balanced' | 'early' | 'research';
  onKill?: 'freeze' | 'stops' | 'flatten';
  sourceDegradedMs?: number;
}): DeskSnapshot {
  const lines = parseJournal(input.journal);
  const symbols = collectSymbols(lines);
  const events = dedupeEvents(
    lines
      .map((line, index) => toActivity(line, index, symbols))
      .filter((item): item is ActivityItem => item !== null)
      .slice(-80)
      .reverse(),
  ).slice(0, 40);
  const closed = roundTrips(lines, symbols);
  const positions = (input.portfolio?.positions ?? []).map((position) => markedPosition(position, input.portfolio?.lastSolPriceUsd));
  const equity = equityOf(input.portfolio);
  const daily = equity === null || !input.portfolio ? null : equity.equity - input.portfolio.dayStartEquitySol;
  return {
    mode: input.mode,
    control: input.control,
    equitySol: equity?.equity ?? null,
    startingEquitySol: input.portfolio ? input.portfolio.dayStartEquitySol : null,
    dailyPnlSol: daily,
    equityBasis: equity?.basis ?? 'cash',
    equityHistory: equityHistory(lines),
    agents: agentCards(lines, input.control, input.now),
    events,
    positions,
    closed: closed.slice(-8).reverse(),
    metrics: metricsOf(closed, lines, positions, equity?.equity ?? null, input.now),
    killSummary: killSummary(lines, input.now),
    sourceHealth: sourceHealth(lines, input.now, input.sourceDegradedMs ?? 120_000),
    pending: pendingRows(input.portfolio, symbols),
    profile: input.profile ?? 'conservative',
    onKill: input.onKill ?? 'freeze',
    debate: debateLines(lines),
    annotations: chartAnnotations(lines, input.now),
    updatedAt: new Date(input.now).toISOString(),
  };
}

/** Desk as of one journal timestamp. Positions are rebuilt from fills up to that time. */
export function buildReplaySnapshot(input: {
  mode: DeskMode;
  journal: string;
  at: string;
  now: number;
  startingSol?: number;
  profile?: DeskSnapshot['profile'];
  onKill?: DeskSnapshot['onKill'];
}): DeskSnapshot {
  const lines = parseJournal(input.journal).filter((line) => String(line.at ?? '') <= input.at);
  const journal = lines.map((line) => JSON.stringify(line)).join('\n');
  return buildDeskSnapshot({
    mode: input.mode,
    control: 'paused',
    portfolio: portfolioFromFills(lines, input.startingSol ?? 10, Date.parse(input.at) || input.now),
    journal,
    now: Date.parse(input.at) || input.now,
    profile: input.profile,
    onKill: input.onKill,
  });
}

function dedupeEvents(events: ActivityItem[]): ActivityItem[] {
  const seen = new Set<string>();
  const unique: ActivityItem[] = [];
  for (const event of events) {
    const key = `${event.kind}|${event.title}|${event.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(event);
  }
  return unique;
}

function parseJournal(text: string): JournalLine[] {
  const lines: JournalLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as JournalLine;
      if (parsed && typeof parsed === 'object') lines.push(parsed);
    } catch {
      continue;
    }
  }
  return lines.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
}

function collectSymbols(lines: JournalLine[]): Map<string, string> {
  const symbols = new Map<string, string>();
  for (const line of lines) {
    const payload = line.payload;
    if (!payload) continue;
    const mint = text(payload.mint);
    const symbol = text(payload.symbol);
    if (mint && symbol) symbols.set(mint, symbol);
  }
  return symbols;
}

function toActivity(line: JournalLine, index: number, symbols: Map<string, string>): ActivityItem | null {
  const at = text(line.at);
  const payload = line.payload ?? {};
  if (!at || !line.type) return null;
  const mint = text(payload.mint);
  const symbol = text(payload.symbol) ?? (mint ? symbols.get(mint) : undefined) ?? 'Unknown';
  const id = `${at}:${line.type}:${mint ?? index}`;
  const tagged = (item: ActivityItem): ActivityItem => ({
    ...item,
    ...(mint ? { mint } : {}),
    agent: line.type,
  });

  if (line.type === 'filter') {
    const decision = text(payload.decision);
    if (decision === 'kill') {
      const failures = Array.isArray(payload.failures) ? payload.failures : [];
      const reasons = failures
        .map((failure) => text(record(failure)?.reason))
        .filter((reason): reason is string => reason !== undefined)
        .slice(0, 3);
      return tagged({ id, at, kind: 'filtered', title: symbol, detail: reasons.join(' · ') || 'Killed by a hard rule' });
    }
    return tagged({ id, at, kind: 'scored', title: symbol, detail: 'Passed the hard filter' });
  }

  if (line.type === 'analyst') {
    const score = payload.score;
    const base = payload.baseScore;
    const adjustment = payload.aiAdjustment;
    const reason = text(payload.aiReason);
    let detail = typeof score === 'number' ? `Score ${score.toFixed(1)}` : 'Scored';
    if (typeof score === 'number' && typeof base === 'number' && typeof adjustment === 'number') {
      const signed = `${adjustment >= 0 ? '+' : ''}${adjustment}`;
      detail = `Score ${score.toFixed(1)} (base ${base.toFixed(1)}, AI ${signed})${reason ? `. ${reason}` : ''}`;
    }
    return tagged({ id, at, kind: 'scored', title: symbol, detail });
  }

  if (line.type === 'risk') {
    if (payload.approved === true) {
      const order = record(payload.order);
      const side = text(order?.side) ?? 'buy';
      const size = typeof order?.sizeSol === 'number' ? `${order.sizeSol} SOL` : 'a sized order';
      return tagged({ id, at, kind: 'scored', title: symbol, detail: `Risk approved ${side} ${size}` });
    }
    const reasons = Array.isArray(payload.reasons) ? payload.reasons : [];
    return tagged({ id, at, kind: 'skipped', title: symbol, detail: text(reasons[0]) ?? 'Risk refused the order' });
  }

  if (line.type === 'execution') {
    const status = text(payload.status) ?? 'failed';
    const fill = record(payload.fill);
    const side = text(fill?.side) ?? 'order';
    if (status === 'filled') {
      return tagged({ id, at, kind: 'traded', title: symbol, detail: `Paper ${side} filled. ${text(payload.reason) ?? ''}`.trim() });
    }
    if (status === 'prepared') {
      return tagged({ id, at, kind: 'skipped', title: symbol, detail: 'Unsigned transaction prepared. Nothing was broadcast.' });
    }
    if (status === 'confirming') {
      return tagged({ id, at, kind: 'skipped', title: symbol, detail: 'Broadcast. Waiting for confirmation before the book changes.' });
    }
    return tagged({ id, at, kind: 'skipped', title: symbol, detail: text(payload.reason) ?? `Execution ${status}` });
  }

  if (line.type === 'scout') {
    const count = typeof payload.count === 'number' ? payload.count : 0;
    const errors = Array.isArray(payload.errors) ? payload.errors.length : 0;
    return tagged({
      id,
      at,
      kind: 'skipped',
      title: 'Scout',
      detail: errors > 0 ? `Listed ${count} mints. ${errors} source${errors === 1 ? '' : 's'} failed.` : `Listed ${count} mints.`,
    });
  }

  return null;
}

function roundTrips(lines: JournalLine[], symbols: Map<string, string>): ClosedTradeRow[] {
  const open = new Map<string, { sol: number; symbol: string }>();
  const closed: ClosedTradeRow[] = [];
  for (const line of lines) {
    if (line.type !== 'execution' || !line.payload || line.payload.status !== 'filled') continue;
    const fill = record(line.payload.fill);
    const mint = text(line.payload.mint);
    const at = text(line.at);
    if (!fill || !mint || !at || typeof fill.sol !== 'number') continue;
    const symbol = symbols.get(mint) ?? shortMint(mint);
    if (fill.side === 'buy') {
      open.set(mint, { sol: fill.sol, symbol });
      continue;
    }
    if (fill.side === 'sell') {
      const entry = open.get(mint);
      closed.push({
        id: `${at}:${mint}`,
        at,
        symbol: entry?.symbol ?? symbol,
        sizeSol: entry?.sol ?? fill.sol,
        pnlSol: entry ? fill.sol - entry.sol : null,
      });
      open.delete(mint);
    }
  }
  return closed;
}

function agentCards(lines: JournalLine[], control: DeskControl, now: number): AgentCard[] {
  const latest = new Map<AgentId, { at: string; action: string }>();
  for (const line of lines) {
    const at = text(line.at);
    if (!at || !line.type) continue;
    const hit = agentTouch(line);
    if (!hit) continue;
    latest.set(hit.id, { at, action: hit.action });
    latest.set('logger', { at, action: `Recorded ${line.type}` });
  }
  return AGENTS.map((agent) => {
    const last = latest.get(agent.id);
    let state: AgentState = 'idle';
    if (control === 'killed') state = 'blocked';
    else if (last && now - Date.parse(last.at) < WORKING_MS) state = 'working';
    return {
      id: agent.id,
      name: agent.name,
      state,
      lastAction: last?.action ?? 'No events yet',
      lastAt: last?.at ?? null,
    };
  });
}

function agentTouch(line: JournalLine): { id: AgentId; action: string } | null {
  const payload = line.payload ?? {};
  const symbol = text(payload.symbol) ?? text(payload.mint) ?? 'a mint';
  if (line.type === 'scout') {
    const count = typeof payload.count === 'number' ? payload.count : 0;
    return { id: 'scout', action: `Listed ${count} mints` };
  }
  if (line.type === 'filter') {
    return { id: 'filter', action: payload.decision === 'pass' ? `Passed ${symbol}` : `Killed ${symbol}` };
  }
  if (line.type === 'analyst') {
    return { id: 'analyst', action: typeof payload.score === 'number' ? `Scored ${symbol} ${payload.score.toFixed(0)}` : `Scored ${symbol}` };
  }
  if (line.type === 'risk') {
    return { id: 'risk', action: payload.approved === true ? `Approved ${symbol}` : `Refused ${symbol}` };
  }
  if (line.type === 'execution') {
    const status = text(payload.status) ?? 'updated';
    return { id: 'executor', action: `${status} ${symbol}` };
  }
  return null;
}

function metricsOf(
  closed: ClosedTradeRow[],
  lines: JournalLine[],
  positions: OpenPositionRow[],
  equity: number | null,
  now: number,
): SummaryMetrics {
  const day = new Date(now).toISOString().slice(0, 10);
  const decided = closed.filter((trade) => trade.pnlSol !== null && trade.pnlSol !== 0);
  const wins = decided.filter((trade) => (trade.pnlSol ?? 0) > 0);
  const losses = decided.filter((trade) => (trade.pnlSol ?? 0) < 0);
  const openSol = positions.reduce((sum, position) => sum + position.sizeSol, 0);
  return {
    winRate: decided.length === 0 ? null : (wins.length / decided.length) * 100,
    avgWinSol: wins.length === 0 ? null : wins.reduce((sum, trade) => sum + (trade.pnlSol ?? 0), 0) / wins.length,
    avgLossSol: losses.length === 0 ? null : losses.reduce((sum, trade) => sum + (trade.pnlSol ?? 0), 0) / losses.length,
    tradesToday: lines.filter((line) => line.type === 'execution' && line.payload?.status === 'filled' && text(line.at)?.startsWith(day)).length,
    openRiskPct: equity && equity > 0 ? (openSol / equity) * 100 : null,
  };
}

function markedPosition(
  position: PortfolioState['positions'][number],
  solPriceUsd: number | undefined,
): OpenPositionRow {
  const row: OpenPositionRow = {
    mint: position.mint,
    symbol: position.symbol,
    entryPriceUsd: position.entryPriceUsd,
    sizeSol: position.entrySol,
    pnlSol: null,
    pnlPct: null,
    stopLossPct: position.stopLossPct,
    openedAt: position.openedAt,
    lastMarkPriceUsd: position.lastMarkPriceUsd !== undefined && position.lastMarkPriceUsd > 0 ? position.lastMarkPriceUsd : null,
  };
  const mark = position.lastMarkPriceUsd;
  if (mark === undefined || !(mark > 0) || solPriceUsd === undefined || !(solPriceUsd > 0) || !(position.entrySol > 0)) {
    return row;
  }
  const valueSol = (position.tokenUi * mark) / solPriceUsd;
  const pnlSol = valueSol - position.entrySol;
  row.pnlSol = pnlSol;
  row.pnlPct = (pnlSol / position.entrySol) * 100;
  return row;
}

function equityHistory(lines: JournalLine[]): Array<{ at: string; equitySol: number }> {
  const points: Array<{ at: string; equitySol: number }> = [];
  for (const line of lines) {
    if (line.type !== 'equity') continue;
    const at = text(line.at);
    const equitySol = line.payload?.equitySol;
    if (!at || typeof equitySol !== 'number' || !Number.isFinite(equitySol)) continue;
    points.push({ at, equitySol });
  }
  const cap = 720;
  if (points.length <= cap) return points;
  const step = (points.length - 1) / (cap - 1);
  const sampled: Array<{ at: string; equitySol: number }> = [];
  for (let index = 0; index < cap; index += 1) {
    const point = points[Math.round(index * step)];
    if (point) sampled.push(point);
  }
  const last = points[points.length - 1];
  if (last && sampled[sampled.length - 1] !== last) sampled[sampled.length - 1] = last;
  return sampled;
}

function equityOf(portfolio: PortfolioState | null): { equity: number; basis: 'mark' | 'cash' | 'cost' } | null {
  if (!portfolio || typeof portfolio.cashSol !== 'number') return null;
  const solPrice = portfolio.lastSolPriceUsd;
  const marked =
    portfolio.positions.length > 0 &&
    solPrice !== undefined &&
    solPrice > 0 &&
    portfolio.positions.every((position) => position.lastMarkPriceUsd !== undefined && position.lastMarkPriceUsd > 0);
  if (marked && solPrice !== undefined) {
    const positionSol = portfolio.positions.reduce(
      (sum, position) => sum + (position.tokenUi * (position.lastMarkPriceUsd ?? 0)) / solPrice,
      0,
    );
    return { equity: portfolio.cashSol + positionSol, basis: 'mark' };
  }
  const cost = portfolio.positions.reduce((sum, position) => sum + position.entrySol, 0);
  return { equity: portfolio.cashSol + cost, basis: cost > 0 ? 'cost' : 'cash' };
}

function killSummary(lines: JournalLine[], now: number): KillCount[] {
  const cutoff = now - 24 * 60 * 60 * 1000;
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (line.type !== 'filter' || line.payload?.decision !== 'kill') continue;
    const at = Date.parse(text(line.at) ?? '');
    if (!Number.isFinite(at) || at < cutoff) continue;
    const failures = Array.isArray(line.payload.failures) ? line.payload.failures : [];
    for (const failure of failures) {
      const rule = text(record(failure)?.rule) ?? 'unknown';
      counts.set(rule, (counts.get(rule) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
}

function sourceHealth(lines: JournalLine[], now: number, degradedMs: number): SourceHealth[] {
  const health = [...lines].reverse().find((line) => line.type === 'health');
  const scouts = lines.filter((line) => line.type === 'scout');
  const scout = scouts.at(-1);
  const rows: SourceHealth[] = [];
  const rpc = health ? text(health.payload?.rpc) : undefined;
  if (health) {
    rows.push({ source: 'rpc', ok: !rpc, detail: rpc ?? 'No RPC error on the last health line.' });
  }
  const errors = Array.isArray(scout?.payload?.errors) ? scout.payload.errors : [];
  const timings = Array.isArray(scout?.payload?.timings) ? scout.payload.timings : [];
  if (!scout) return rows;
  if (errors.length === 0) {
    if (timings.length === 0) {
      rows.push({ source: 'scout', ok: true, detail: 'Last scout reported no source errors.' });
      return rows;
    }
    for (const timing of timings) {
      const item = record(timing);
      const source = text(item?.source) ?? 'source';
      const latencyMs = typeof item?.ms === 'number' ? item.ms : undefined;
      const errorRate = errorRateFor(scouts, source);
      const rateNote = errorRate === undefined ? '' : ` Error rate ${Math.round(errorRate * 100)}% over recent scouts.`;
      rows.push({
        source,
        ok: item?.ok !== false,
        detail: `${latencyMs !== undefined ? `${latencyMs}ms.` : 'No timing recorded.'}${rateNote}`,
        ...(latencyMs !== undefined ? { latencyMs } : {}),
        ...(errorRate !== undefined ? { errorRate } : {}),
      });
    }
    return rows;
  }
  for (const error of errors) {
    const item = record(error);
    const source = text(item?.source) ?? 'source';
    const timing = timings.find((row) => text(record(row)?.source) === source);
    const latencyMs = typeof record(timing)?.ms === 'number' ? (record(timing)?.ms as number) : undefined;
    const ms = latencyMs !== undefined ? ` ${latencyMs}ms.` : '';
    const since = failingSince(scouts, source);
    const elapsed = since ? now - Date.parse(since) : 0;
    const degraded = Number.isFinite(elapsed) && elapsed >= degradedMs;
    const degradedNote = degraded ? ` Degraded for ${Math.max(1, Math.round(elapsed / 60_000))} min.` : '';
    const errorRate = errorRateFor(scouts, source);
    const rateNote = errorRate === undefined ? '' : ` Error rate ${Math.round(errorRate * 100)}%.`;
    rows.push({
      source,
      ok: false,
      detail: `${text(item?.message) ?? 'source failed'}.${ms}${degradedNote}${rateNote}`.replace('..', '.'),
      ...(latencyMs !== undefined ? { latencyMs } : {}),
      ...(errorRate !== undefined ? { errorRate } : {}),
      ...(degraded ? { degraded: true } : {}),
    });
  }
  return rows;
}

function errorRateFor(scouts: JournalLine[], source: string): number | undefined {
  const recent = scouts.slice(-5);
  let seen = 0;
  let failed = 0;
  for (const line of recent) {
    const timings = Array.isArray(line.payload?.timings) ? line.payload.timings : [];
    const errors = Array.isArray(line.payload?.errors) ? line.payload.errors : [];
    const timed = timings.some((row) => text(record(row)?.source) === source);
    const broken = errors.some((row) => text(record(row)?.source) === source);
    if (!timed && !broken) continue;
    seen += 1;
    if (broken) failed += 1;
  }
  if (seen === 0) return undefined;
  return failed / seen;
}

function debateLines(lines: JournalLine[]): DebateLine[] {
  const rows: DebateLine[] = [];
  for (const line of lines) {
    if (!line.type || !['debate', 'challenger', 'exit-plan', 'theme', 'narrative', 'shadow'].includes(line.type)) continue;
    rows.push({ agent: line.type, text: debateText(line) });
  }
  return rows.slice(-8);
}

function debateText(line: JournalLine): string {
  const payload = line.payload;
  if (typeof payload?.note === 'string') return payload.note;
  if (typeof payload?.reason === 'string') return payload.reason;
  if (Array.isArray(payload?.reasons)) return payload.reasons.map((item) => String(item)).join('. ');
  if (payload?.action) return `${String(payload.action)} ${payload.analystScore ?? ''} -> ${payload.challengerScore ?? ''}`.trim();
  return line.type ?? 'note';
}

function chartAnnotations(lines: JournalLine[], now: number): DeskAnnotation[] {
  const rows: DeskAnnotation[] = [];
  const cutoff = now - 86_400_000;
  for (const line of lines) {
    const atMs = Date.parse(line.at ?? '');
    if (!Number.isFinite(atMs) || atMs < cutoff || !line.at) continue;
    if (line.type === 'filter' && line.payload?.decision === 'kill') rows.push({ at: line.at, label: 'kill' });
    const reasons = line.type === 'risk' && Array.isArray(line.payload?.reasons) ? line.payload.reasons.join(' ') : '';
    if (reasons.includes('daily PnL')) rows.push({ at: line.at, label: 'daily loss' });
    const errors = line.type === 'health' ? line.payload?.sourceErrors : undefined;
    if (Array.isArray(errors) && errors.length > 0) rows.push({ at: line.at, label: 'source degraded' });
  }
  return rows.slice(-12);
}

function portfolioFromFills(lines: JournalLine[], starting: number, now: number): PortfolioState {
  const book: PortfolioState = {
    cashSol: starting,
    realizedPnlSol: 0,
    dayKey: '',
    dayStartEquitySol: starting,
    positions: [],
    usedDecisionIds: [],
    pendingMints: [],
    pendingConfirmations: [],
  };
  for (const line of lines) {
    if (line.type !== 'execution' || line.payload?.status !== 'filled') continue;
    const fill = record(line.payload?.fill);
    const side = text(fill?.side);
    const mint = text(line.payload?.mint);
    if (!mint || (side !== 'buy' && side !== 'sell')) continue;
    const sol = typeof fill?.sol === 'number' ? fill.sol : 0;
    const price = typeof fill?.execPriceUsd === 'number' ? fill.execPriceUsd : 0;
    if (side === 'buy') {
      book.cashSol -= sol;
      book.positions.push({
        mint,
        symbol: text(line.payload?.symbol) ?? shortMint(mint),
        decimals: 6,
        tokenRaw: '1',
        tokenUi: 1,
        entryPriceUsd: price,
        entrySol: sol,
        openedAt: Date.parse(line.at ?? '') || now,
        highWaterPriceUsd: price,
        stopLossPct: 15,
        trailingStopPct: 12,
        priceMisses: 0,
      });
    } else {
      const index = book.positions.findIndex((position) => position.mint === mint);
      if (index >= 0) book.positions.splice(index, 1);
      book.cashSol += sol;
    }
  }
  return book;
}

function failingSince(scouts: JournalLine[], source: string): string | undefined {
  let since: string | undefined;
  for (let index = scouts.length - 1; index >= 0; index -= 1) {
    const line = scouts[index];
    const errors = Array.isArray(line?.payload?.errors) ? line.payload.errors : [];
    const hit = errors.some((error) => text(record(error)?.source) === source);
    if (!hit) break;
    since = line?.at ?? since;
  }
  return since;
}

function pendingRows(portfolio: PortfolioState | null, symbols: Map<string, string>): PendingRow[] {
  if (!portfolio) return [];
  const rows: PendingRow[] = [];
  for (const mint of portfolio.pendingMints ?? []) {
    rows.push({ mint, symbol: symbols.get(mint) ?? shortMint(mint), kind: 'unsigned' });
  }
  for (const pending of portfolio.pendingConfirmations ?? []) {
    rows.push({ mint: pending.mint, symbol: pending.symbol, kind: 'confirming', signature: pending.signature });
  }
  return rows;
}

function shortMint(mint: string): string {
  return mint.length > 8 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}
