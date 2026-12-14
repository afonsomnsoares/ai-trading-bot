import { useMemo, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { RANGES, buildCurve, sliceCurve, type EquityPoint, type RangeKey } from '../data/curve';
import { signedSol, sol, tone } from '../format';
import type { DeskSnapshot } from '../types';

export function EquityChart({ desk, sample }: { desk: DeskSnapshot; sample: boolean }) {
  const [range, setRange] = useState<RangeKey>('7D');
  const series = useMemo(() => buildCurve(desk, sample), [desk, sample]);
  const spec = RANGES.find((item) => item.id === range) ?? RANGES[0];
  const points = useMemo(() => sliceCurve(series, spec?.ms ?? Number.POSITIVE_INFINITY), [series, spec]);
  const first = points[0]?.equity ?? null;
  const last = points[points.length - 1]?.equity ?? null;
  const delta = first === null || last === null ? null : last - first;
  const domain = domainOf(points);
  const span = domain[1] - domain[0];
  const curve = sample ? 'monotone' : 'stepAfter';

  const stats = windowStats(points);

  return (
    <section id="overview" className="scroll-mt-20 overflow-hidden rounded-xl border border-white/8 bg-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div>
          <div className="text-[11px] tracking-[0.16em] text-faint uppercase">Equity curve</div>
          <div className="mt-2 flex flex-wrap items-baseline gap-3">
            <span className="font-mono text-3xl leading-none font-medium tabular-nums text-ink sm:text-4xl">{sol(desk.equitySol)}</span>
            <span className="text-sm text-faint">SOL</span>
            <span className={`font-mono text-sm font-medium tabular-nums ${tone(delta) === 'good' ? 'text-up' : tone(delta) === 'bad' ? 'text-down' : 'text-muted'}`}>
              {signedSol(delta)} {spec?.label}
            </span>
          </div>
        </div>
        <div className="flex rounded-lg bg-black/30 p-0.5" role="tablist" aria-label="Equity range">
          {RANGES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === range}
              className={`h-7 rounded-md px-2.5 text-[11px] font-medium tracking-wide ${
                item.id === range ? 'bg-white/10 text-ink' : 'text-faint hover:text-ink'
              }`}
              onClick={() => setRange(item.id)}
            >
              {item.id}
            </button>
          ))}
        </div>
      </div>
      <div className="h-[250px] px-1 pt-2 sm:h-[300px]">
        {points.length === 0 ? (
          <p className="px-5 py-16 text-sm text-muted">
            {sample
              ? 'Equity history appears once the book has a value.'
              : 'Waiting for the paper desk to report equity. Start the loop with npm run paper.'}
          </p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="equity-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2ec8e8" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="#2ec8e8" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.06)" />
              <XAxis
                dataKey="at"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                tickFormatter={(value: number) => formatAxis(value, range)}
                tick={{ fill: '#6b7280', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                minTickGap={72}
              />
              <YAxis
                domain={domain}
                tickFormatter={(value: number) => value.toFixed(span < 0.25 ? 3 : 2)}
                tick={{ fill: '#6b7280', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={56}
                tickCount={5}
              />
              <Tooltip
                content={(props) => <Tip active={props.active} payload={props.payload} />}
                cursor={{ stroke: 'rgba(255,255,255,0.22)', strokeWidth: 1 }}
              />
              <Area
                type={curve}
                dataKey="equity"
                stroke="#2ec8e8"
                strokeWidth={7}
                strokeOpacity={0.18}
                fill="none"
                dot={false}
                tooltipType="none"
                isAnimationActive={false}
              />
              <Area
                type={curve}
                dataKey="equity"
                stroke="#2ec8e8"
                strokeWidth={2}
                fill="url(#equity-fill)"
                dot={false}
                activeDot={{ r: 4, fill: '#2ec8e8', stroke: '#070c14', strokeWidth: 2 }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="grid grid-cols-2 border-t border-white/8 sm:grid-cols-4">
        <Metric label="Start" value={sol(stats.start)} />
        <Metric label="High" value={sol(stats.high)} mood="good" />
        <Metric label="Low" value={sol(stats.low)} />
        <Metric label="Trades" value={String(desk.metrics.tradesToday)} />
      </div>
    </section>
  );
}

function Metric({ label, value, mood = 'muted' }: { label: string; value: string; mood?: 'good' | 'bad' | 'muted' }) {
  const color = mood === 'good' ? 'text-up' : mood === 'bad' ? 'text-down' : 'text-ink';
  return (
    <div className="border-white/8 px-4 py-3 sm:border-l sm:first:border-l-0">
      <div className="text-[10px] tracking-[0.14em] text-faint uppercase">{label}</div>
      <div className={`mt-1 font-mono text-sm tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

function Tip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ value?: unknown; payload?: Partial<EquityPoint> }>;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0];
  const at = row?.payload?.at;
  const value = typeof row?.value === 'number' ? row.value : null;
  if (at === undefined || value === null) return null;
  return (
    <div className="rounded-lg border border-white/10 bg-[#101923] px-3 py-2 shadow-lg">
      <div className="text-[11px] text-faint">
        {new Date(at).toLocaleString('en-GB', { hour12: false, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
      </div>
      <div className="mt-1 font-mono text-sm text-ink tabular-nums">{sol(value)} SOL</div>
    </div>
  );
}

function formatAxis(at: number, range: RangeKey): string {
  const date = new Date(at);
  if (range === '1D') return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function windowStats(points: EquityPoint[]): { start: number | null; high: number | null; low: number | null } {
  const first = points[0];
  if (!first) return { start: null, high: null, low: null };
  let high = first.equity;
  let low = first.equity;
  for (const point of points) {
    if (point.equity > high) high = point.equity;
    if (point.equity < low) low = point.equity;
  }
  return { start: first.equity, high, low };
}

function domainOf(points: EquityPoint[]): [number, number] {
  const first = points[0]?.equity ?? 0;
  let min = first;
  let max = first;
  for (const point of points) {
    if (point.equity < min) min = point.equity;
    if (point.equity > max) max = point.equity;
  }
  const span = Math.max(max - min, Math.abs(max) * 0.012, 0.02);
  const pad = span * 0.28;
  return [min - pad, max + pad];
}
