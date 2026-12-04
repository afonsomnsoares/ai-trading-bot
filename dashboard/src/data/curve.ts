import type { DeskSnapshot, OpenPositionRow } from '../types';

export interface EquityPoint {
  at: number;
  equity: number;
}

export type RangeKey = '1D' | '7D' | '30D' | '90D' | 'ALL';

export const RANGES: Array<{ id: RangeKey; ms: number; label: string }> = [
  { id: '1D', ms: 24 * 60 * 60 * 1000, label: '24H' },
  { id: '7D', ms: 7 * 24 * 60 * 60 * 1000, label: '7D' },
  { id: '30D', ms: 30 * 24 * 60 * 60 * 1000, label: '30D' },
  { id: '90D', ms: 90 * 24 * 60 * 60 * 1000, label: '90D' },
  { id: 'ALL', ms: Number.POSITIVE_INFINITY, label: 'all' },
];

export function unrealizedSol(positions: OpenPositionRow[]): number | null {
  if (positions.length === 0) return 0;
  if (positions.some((position) => position.pnlSol === null)) return null;
  return positions.reduce((sum, position) => sum + (position.pnlSol ?? 0), 0);
}

export function buildCurve(desk: DeskSnapshot, sample: boolean): EquityPoint[] {
  const end = desk.equitySol;
  if (end === null) return [];
  const parsed = Date.parse(desk.updatedAt);
  const endAt = Number.isFinite(parsed) ? parsed : Date.now();
  if (sample) return ensureLine(samplePath(endAt, end));
  const history = historyPath(desk, endAt, end);
  if (history.length > 0) return ensureLine(history);
  return ensureLine(bookPath(desk, endAt, end));
}

export function sliceCurve(points: EquityPoint[], ms: number): EquityPoint[] {
  if (points.length === 0 || !Number.isFinite(ms)) return points;
  const end = points[points.length - 1]?.at ?? 0;
  const sliced = points.filter((point) => point.at >= end - ms);
  return ensureLine(sliced.length > 0 ? sliced : points.slice(-1));
}

function samplePath(endAt: number, end: number): EquityPoint[] {
  const rand = hash(0x5eed);
  const steps = 24 * 30;
  const startAt = endAt - 30 * 24 * 60 * 60 * 1000;
  const span = Math.max(0.04, Math.abs(end) * 0.061);
  const points: EquityPoint[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const base = end - span + span * Math.pow(t, 0.82);
    const wave = Math.sin(t * Math.PI * 2.2) * (1 - t * 0.35) * span * 0.12;
    const noise = (rand() - 0.5) * span * 0.012;
    points.push({
      at: startAt + index * 60 * 60 * 1000,
      equity: base + wave + noise,
    });
  }
  const last = points[points.length - 1];
  if (!last) return [{ at: endAt, equity: end }];
  const shift = end - last.equity;
  return points.map((point, index) => ({
    at: index === points.length - 1 ? endAt : point.at,
    equity: point.equity + shift,
  }));
}

function historyPath(desk: DeskSnapshot, endAt: number, end: number): EquityPoint[] {
  const points = (desk.equityHistory ?? [])
    .map((point) => ({ at: Date.parse(point.at), equity: point.equitySol }))
    .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.equity))
    .sort((a, b) => a.at - b.at);
  const last = points[points.length - 1];
  if (last && Math.abs(last.equity - end) > 1e-8 && endAt >= last.at) {
    points.push({ at: endAt, equity: end });
  }
  return points;
}

function bookPath(desk: DeskSnapshot, endAt: number, end: number): EquityPoint[] {
  const trades = desk.closed
    .filter((trade) => trade.pnlSol !== null && Number.isFinite(Date.parse(trade.at)))
    .map((trade) => ({ at: Date.parse(trade.at), pnl: trade.pnlSol ?? 0 }))
    .sort((a, b) => a.at - b.at);
  const realized = trades.reduce((sum, trade) => sum + trade.pnl, 0);
  let equity = end - realized;
  const points: EquityPoint[] = [];
  const openedAt = trades[0] ? trades[0].at - 60_000 : endAt - 24 * 60 * 60 * 1000;
  points.push({ at: openedAt, equity });
  if (trades.length === 0 && desk.dailyPnlSol !== null) {
    points[0] = { at: endAt - 24 * 60 * 60 * 1000, equity: end - desk.dailyPnlSol };
  }
  for (const trade of trades) {
    equity += trade.pnl;
    points.push({ at: trade.at, equity });
  }
  const previous = points[points.length - 1];
  if (!previous || previous.at < endAt) points.push({ at: endAt, equity: end });
  else points[points.length - 1] = { at: endAt, equity: end };
  return points;
}

function ensureLine(points: EquityPoint[]): EquityPoint[] {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const first = sorted[0];
  if (!first) return [];
  if (sorted.length === 1) return [{ at: first.at - 60 * 60 * 1000, equity: first.equity }, first];
  return sorted;
}

function hash(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
