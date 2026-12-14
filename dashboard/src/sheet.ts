import { buildCurve, RANGES, sliceCurve, unrealizedSol, type RangeKey } from './data/curve';
import { price, signedSol, sol } from './format';
import type { ActivityItem, DeskSnapshot } from './types';

export type Verdict = 'BUY' | 'WATCH' | 'BLOCKED' | 'SELL';
export type MarkerKind = 'buy' | 'sell' | 'stop';
export type MoneyUnit = 'usd' | 'sol';

export interface ChartPoint {
  x: number;
  value: number;
}

export interface ChartMarker {
  x: number;
  value: number;
  kind: MarkerKind;
}

export interface SignalRow {
  token: string;
  source: string;
  liquidity: string;
  top10: string;
  ai: string;
  verdict: Verdict;
  note: string;
}

export interface PositionRow {
  token: string;
  size: string;
  entry: string;
  pnl: string;
  pnlTone: 'up' | 'down' | 'ink';
  exit: string;
}

export interface StatCell {
  label: string;
  value: string;
  tone: 'up' | 'down' | 'ink';
}

export interface SheetModel {
  sample: boolean;
  subtitle: string;
  modeLabel: string;
  profileLabel: string;
  live: boolean;
  paused: boolean;
  killed: boolean;
  chartTitle: string;
  chartSubtitle: string;
  unit: MoneyUnit;
  points: ChartPoint[];
  markers: ChartMarker[];
  startValue: number | null;
  startLabel: string;
  yDomain: [number, number];
  yTicks: number[];
  xTicks: Array<{ x: number; label: string }>;
  smooth: boolean;
  stats: StatCell[];
  book: StatCell[];
  signals: SignalRow[];
  positions: PositionRow[];
  narrativeTitle: string;
  narrative: string;
  sourceNote: string | null;
  pendingNote: string | null;
}

const DAY = 24 * 60 * 60 * 1000;
const MAX_OPEN = 3;

export const RULES: Array<[string, string]> = [
  ['Mint and freeze authority revoked', 'Required'],
  ['Liquidity locked or burned', 'Required'],
  ['Minimum liquidity', '$15,000'],
  ['Max top 10 holder share', '30%'],
  ['Position size', '0.25 SOL / 5%'],
  ['Stop loss / daily loss limit', '15% / 0.5 SOL'],
];

export function buildSheet(desk: DeskSnapshot, sample: boolean, range: RangeKey = '30D'): SheetModel {
  if (sample) return templateSheet(desk);
  return liveSheet(desk, range);
}

function templateSheet(desk: DeskSnapshot): SheetModel {
  const points: ChartPoint[] = [
    [1, 1004],
    [3, 1006],
    [4, 1016],
    [5, 1022],
    [7, 1010],
    [8, 1004],
    [9, 992],
    [11, 1036],
    [12, 1052],
    [13, 1056],
    [14, 1042],
    [16, 1032],
    [17, 1048],
    [18, 1066],
    [19, 1062],
    [21, 1078],
    [22, 1092],
    [23, 1098],
    [25, 1086],
    [27, 1094],
    [29, 1090],
    [31, 1097],
  ].map(([x, value]) => ({ x: x ?? 0, value: value ?? 0 }));

  return {
    sample: true,
    subtitle: 'AI meme coin trader · dashboard template · every number is sample data',
    ...flags(desk),
    chartTitle: 'Account value, last 30 days',
    chartSubtitle: 'Each marker is a trade the bot made. Compare the line to the dashed starting balance.',
    unit: 'usd',
    points,
    markers: [
      { x: 4, value: 1016, kind: 'buy' },
      { x: 9, value: 992, kind: 'stop' },
      { x: 12, value: 1052, kind: 'buy' },
      { x: 13, value: 1056, kind: 'sell' },
      { x: 18, value: 1066, kind: 'buy' },
      { x: 19, value: 1062, kind: 'sell' },
      { x: 23, value: 1098, kind: 'buy' },
    ],
    startValue: 1000,
    startLabel: 'start $1,000',
    yDomain: [940, 1100],
    yTicks: [1100, 1060, 1020, 980, 940],
    xTicks: [
      { x: 1, label: 'Day 1' },
      { x: 11, label: 'Day 11' },
      { x: 21, label: 'Day 21' },
      { x: 31, label: 'Day 31' },
    ],
    smooth: true,
    stats: [
      { label: 'Portfolio', value: '$1,097', tone: 'ink' },
      { label: '30-day return', value: '+9.7%', tone: 'up' },
      { label: 'Worst dip', value: '-6.1%', tone: 'down' },
      { label: 'Win rate', value: '38%', tone: 'ink' },
      { label: 'Open trades', value: '3 / 5', tone: 'ink' },
    ],
    book: [],
    signals: [
      { token: '$SAMPLE1', source: 'X trend', liquidity: '$64k', top10: '22%', ai: '81', verdict: 'BUY', note: '' },
      { token: '$SAMPLE2', source: 'New pool', liquidity: '$31k', top10: '34%', ai: '64', verdict: 'WATCH', note: '' },
      { token: '$SAMPLE3', source: 'Whale buy', liquidity: '$12k', top10: '61%', ai: '72', verdict: 'BLOCKED', note: '' },
      { token: '$SAMPLE4', source: 'Telegram', liquidity: '$57k', top10: '25%', ai: '77', verdict: 'BUY', note: '' },
    ],
    positions: [
      { token: '$SAMPLE4', size: '$50', entry: '0.0021', pnl: '+18%', pnlTone: 'up', exit: 'Trail 10%' },
      { token: '$SAMPLE5', size: '$50', entry: '0.0168', pnl: '+6%', pnlTone: 'up', exit: 'TP +60%' },
      { token: '$SAMPLE6', size: '$50', entry: '0.0008', pnl: '-9%', pnlTone: 'down', exit: 'Stop −20%' },
    ],
    narrativeTitle: 'Why the AI bought $SAMPLE1',
    narrative:
      'Trending meme with organic growth: mentions come from many distinct accounts, not a few promoters. Liquidity is locked, the top 10 holders own a modest share, and the deployer hasn’t sold. Score 81 of 100. Main risk: hype can reverse in minutes, so size stays small.',
    sourceNote: null,
    pendingNote: null,
  };
}

function liveSheet(desk: DeskSnapshot, range: RangeKey): SheetModel {
  const windowMs = RANGES.find((item) => item.id === range)?.ms ?? 30 * DAY;
  const series = sliceCurve(buildCurve(desk, false), windowMs);
  const points = series.map((point) => ({ x: point.at, value: point.equity }));
  const start = points[0]?.value ?? null;
  const markers = tradeMarkers(desk, series);
  const domain = yDomain(points.map((point) => point.value), start);
  const unrealized = unrealizedSol(desk.positions);

  return {
    sample: false,
    subtitle:
      desk.mode === 'live'
        ? 'AI meme coin trader · live book · Solana'
        : 'AI meme coin trader · paper book · Solana',
    ...flags(desk),
    chartTitle: rangeTitle(range),
    chartSubtitle:
      markers.length > 0
        ? `Each marker is a fill on this book. Equity basis: ${desk.equityBasis}.`
        : `The line is marked equity from the journal. Equity basis: ${desk.equityBasis}.`,
    unit: 'sol',
    points,
    markers,
    startValue: start,
    startLabel: start === null ? 'start' : `start ${sol(start)} SOL`,
    yDomain: domain,
    yTicks: ticks(domain, 5),
    xTicks: timeTicks(points),
    smooth: false,
    stats: [
      { label: 'Portfolio', value: desk.equitySol === null ? '--' : `${sol(desk.equitySol)} SOL`, tone: 'ink' },
      { label: range === 'ALL' ? 'Return' : `${rangeLabel(range)} return`, value: signedPct(windowReturn(points)), tone: toneOf(windowReturn(points)) },
      { label: 'Worst dip', value: signedPct(worstDip(points)), tone: toneOf(worstDip(points)) },
      { label: 'Win rate', value: desk.metrics.winRate === null ? '--' : `${Math.round(desk.metrics.winRate)}%`, tone: 'ink' },
      { label: 'Open trades', value: `${desk.positions.length} / ${MAX_OPEN}`, tone: 'ink' },
    ],
    book: [
      { label: 'Daily PnL', value: solAmount(desk.dailyPnlSol), tone: toneOf(desk.dailyPnlSol) },
      { label: 'Unrealized', value: solAmount(unrealized), tone: toneOf(unrealized) },
      { label: 'Trades today', value: String(desk.metrics.tradesToday), tone: 'ink' },
      { label: 'Open risk', value: desk.metrics.openRiskPct === null ? '--' : `${desk.metrics.openRiskPct.toFixed(1)}%`, tone: 'ink' },
      { label: 'Avg win', value: solAmount(desk.metrics.avgWinSol), tone: toneOf(desk.metrics.avgWinSol) },
      { label: 'Avg loss', value: solAmount(desk.metrics.avgLossSol), tone: toneOf(desk.metrics.avgLossSol) },
    ],
    signals: desk.events.filter((event) => event.title !== 'Scout').slice(0, 5).map(signalFrom),
    positions: desk.positions.map(positionFrom),
    ...narrative(desk),
    sourceNote: sourceNote(desk),
    pendingNote: pendingNote(desk),
  };
}

function solAmount(value: number | null): string {
  if (value === null) return '--';
  return `${signedSol(value)} SOL`;
}

function rangeTitle(range: RangeKey): string {
  if (range === '1D') return 'Account value, last 24 hours';
  if (range === '7D') return 'Account value, last 7 days';
  if (range === '90D') return 'Account value, last 90 days';
  if (range === 'ALL') return 'Account value';
  return 'Account value, last 30 days';
}

function rangeLabel(range: RangeKey): string {
  if (range === '1D') return '24-hour';
  if (range === '7D') return '7-day';
  if (range === '90D') return '90-day';
  return '30-day';
}

function flags(desk: DeskSnapshot): Pick<SheetModel, 'modeLabel' | 'live' | 'paused' | 'killed' | 'profileLabel'> {
  const killed = desk.control === 'killed';
  const paused = desk.control === 'paused';
  const live = desk.mode === 'live';
  const modeLabel = killed ? 'KILLED' : paused ? 'PAUSED' : live ? 'LIVE TRADING' : 'PAPER TRADING';
  const profile = desk.profile ?? 'conservative';
  const profileLabel = profile === 'early' ? 'EARLY' : profile === 'balanced' ? 'BALANCED' : 'CONSERVATIVE';
  return { modeLabel, live, paused, killed, profileLabel };
}

function signalFrom(event: ActivityItem): SignalRow {
  const score = event.detail.match(/Score\s+([0-9]+(?:\.[0-9]+)?)/);
  const liquidity = event.detail.match(/liquidity \$([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const top10 = event.detail.match(/top 10 hold\s+([0-9.]+%)/i);
  const ai = score?.[1];
  return {
    token: event.title === 'Unknown' ? 'Unknown' : `$${event.title}`,
    source: sourceOf(event),
    liquidity: liquidity?.[1] ? `$${liquidity[1]}` : '--',
    top10: top10?.[1] ?? '--',
    ai: ai ? String(Math.round(Number(ai))) : '--',
    verdict: verdictOf(event),
    note: event.detail,
  };
}

function sourceOf(event: ActivityItem): string {
  if (event.kind === 'filtered') return 'Filter';
  if (event.kind === 'traded') return 'Fill';
  if (event.kind === 'scored') return 'Score';
  return 'Desk';
}

function verdictOf(event: ActivityItem): Verdict {
  if (event.kind === 'filtered') return 'BLOCKED';
  if (event.kind === 'traded' && /buy/i.test(event.detail)) return 'BUY';
  if (event.kind === 'traded') return 'SELL';
  return 'WATCH';
}

function positionFrom(position: DeskSnapshot['positions'][number]): PositionRow {
  const pnl = position.pnlPct;
  return {
    token: `$${position.symbol}`,
    size: `${sol(position.sizeSol, position.sizeSol < 1 ? 2 : 2)} SOL`,
    entry: price(position.entryPriceUsd),
    pnl: pnl === null ? '--' : signedPct(pnl),
    pnlTone: pnl === null || pnl === 0 ? 'ink' : pnl > 0 ? 'up' : 'down',
    exit: `Stop −${Math.round(position.stopLossPct)}%`,
  };
}

function narrative(desk: DeskSnapshot): Pick<SheetModel, 'narrativeTitle' | 'narrative'> {
  const buy = desk.events.find((event) => event.kind === 'traded' && /buy/i.test(event.detail));
  if (buy) {
    const score = desk.events.find((event) => event.kind === 'scored' && event.title === buy.title);
    const parts = [score?.detail, buy.detail].filter((part): part is string => Boolean(part));
    return {
      narrativeTitle: `Why the desk bought $${buy.title}`,
      narrative: parts.join(' ') || 'Risk approved the buy.',
    };
  }
  const reasons = (desk.killSummary ?? []).slice(0, 3).map((item) => ruleLabel(item.rule));
  const because = reasons.length > 0 ? ` The rules that fired most often were ${reasons.join(', ')}.` : '';
  return {
    narrativeTitle: 'Why the desk has not bought',
    narrative: `No mint has cleared Risk on this book.${because} Unknown authority, liquidity, or holder data stays a kill.`,
  };
}

function ruleLabel(rule: string): string {
  const labels: Record<string, string> = {
    mint_authority_revoked: 'mint authority',
    freeze_authority_revoked: 'freeze authority',
    lp_burned_or_locked: 'LP not burned or locked',
    max_top10_holders: 'top 10 concentration',
    max_bundle_pct: 'bundle share',
    honeypot: 'honeypot',
    dev_sold: 'dev sold',
    min_liquidity: 'thin liquidity',
    min_volume: 'thin volume',
    token_age: 'token age',
  };
  return labels[rule] ?? rule.replaceAll('_', ' ');
}

function sourceNote(desk: DeskSnapshot): string | null {
  const down = (desk.sourceHealth ?? []).filter((source) => !source.ok);
  if (down.length === 0) return null;
  const names = down.map((source) => source.source).join(', ');
  return down.length === 1 ? `${names} last reported a failure. The other sources still feed the desk.` : `${names} last reported a failure.`;
}

function pendingNote(desk: DeskSnapshot): string | null {
  const count = desk.pending?.length ?? 0;
  if (count === 0) return null;
  return count === 1 ? '1 transaction is still unsigned or waiting for confirmation.' : `${count} transactions are still unsigned or waiting for confirmation.`;
}

function tradeMarkers(desk: DeskSnapshot, series: Array<{ at: number; equity: number }>): ChartMarker[] {
  const markers: ChartMarker[] = [];
  for (const event of desk.events) {
    if (event.kind !== 'traded' || !/buy/i.test(event.detail)) continue;
    const at = Date.parse(event.at);
    const value = nearest(series, at);
    if (value === null) continue;
    markers.push({ x: at, value, kind: 'buy' });
  }
  for (const trade of desk.closed) {
    if (trade.pnlSol === null || trade.pnlSol === 0) continue;
    const at = Date.parse(trade.at);
    const value = nearest(series, at);
    if (value === null) continue;
    markers.push({ x: at, value, kind: trade.pnlSol > 0 ? 'sell' : 'stop' });
  }
  return markers;
}

function nearest(series: Array<{ at: number; equity: number }>, at: number): number | null {
  const first = series[0];
  if (!first || !Number.isFinite(at)) return null;
  let best = first;
  let dist = Math.abs(first.at - at);
  for (const point of series) {
    const next = Math.abs(point.at - at);
    if (next < dist) {
      best = point;
      dist = next;
    }
  }
  return best.equity;
}

function windowReturn(points: ChartPoint[]): number | null {
  const first = points[0]?.value;
  const last = points[points.length - 1]?.value;
  if (first === undefined || last === undefined || points.length < 2 || first === 0) return null;
  return ((last - first) / Math.abs(first)) * 100;
}

function worstDip(points: ChartPoint[]): number | null {
  const first = points[0];
  if (!first || points.length < 2) return null;
  let peak = first.value;
  let worst = 0;
  for (const point of points) {
    peak = Math.max(peak, point.value);
    if (peak > 0) worst = Math.min(worst, ((point.value - peak) / peak) * 100);
  }
  return worst;
}

function signedPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '--';
  const body = `${Math.abs(value).toFixed(1)}%`;
  if (value > 0) return `+${body}`;
  if (value < 0) return `-${body}`;
  return body;
}

function toneOf(value: number | null): 'up' | 'down' | 'ink' {
  if (value === null || value === 0) return 'ink';
  return value > 0 ? 'up' : 'down';
}

function yDomain(values: number[], start: number | null): [number, number] {
  const all = start === null ? values : [...values, start];
  if (all.length === 0) return [0, 1];
  let min = Math.min(...all);
  let max = Math.max(...all);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    const pad = Math.max(Math.abs(min) * 0.08, 0.05);
    return [min - pad, max + pad];
  }
  const pad = (max - min) * 0.2;
  return [min - pad, max + pad];
}

function ticks(domain: [number, number], count: number): number[] {
  const [min, max] = domain;
  if (count < 2) return [max];
  return Array.from({ length: count }, (_, index) => max - ((max - min) * index) / (count - 1));
}

function timeTicks(points: ChartPoint[]): Array<{ x: number; label: string }> {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return [];
  const span = Math.max(0, last.x - first.x);
  return [0, 1, 2, 3].map((index) => {
    const x = first.x + (span * index) / 3;
    return { x, label: axisLabel(x, span) };
  });
}

function axisLabel(at: number, span: number): string {
  const date = new Date(at);
  if (span > 2 * DAY) return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}
