import { useEffect, useState } from 'react';
import { RANGES, type RangeKey } from '../data/curve';
import type { DeskFeed } from '../data/useDesk';
import { sol } from '../format';
import type { ControlAction, DeskSnapshot } from '../types';
import { buildSheet, RULES, type PositionRow, type SignalRow, type Verdict } from '../sheet';
import { AccountChart, ChartLegend } from './AccountChart';
import { Activity } from './Activity';
import { Agents } from './Agents';
import { Health } from './Health';
import { Positions } from './Positions';

export function DeskPage({
  desk,
  sample,
  feed,
  notice,
  onControl,
}: {
  desk: DeskSnapshot;
  sample: boolean;
  feed: DeskFeed;
  notice: string | null;
  onControl: (action: ControlAction) => void;
}) {
  const [range, setRange] = useState<RangeKey>('30D');
  const sheet = buildSheet(desk, sample, range);
  const [now, setNow] = useState(() => Date.now());
  const high = sheet.points.reduce((best, point) => Math.max(best, point.value), Number.NEGATIVE_INFINITY);
  const low = sheet.points.reduce((best, point) => Math.min(best, point.value), Number.POSITIVE_INFINITY);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="min-h-screen bg-paper text-ink">
      <div className="mx-auto max-w-[1080px] px-4 py-6 sm:px-8 sm:py-8">
        <header className="flex flex-col gap-4 border-b border-ink pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="inline-block border border-ink bg-mark px-2 py-1 text-[22px] leading-none font-bold tracking-tight">[AI BOT]</div>
            <p className="mt-2 max-w-xl text-sm text-muted">{sheet.subtitle}</p>
          </div>
          <Controls
            modeLabel={sheet.modeLabel}
            live={sheet.live}
            paused={sheet.paused}
            killed={sheet.killed}
            onControl={onControl}
          />
        </header>

        {sheet.live ? (
          <p className="mt-4 border border-stop px-3 py-2 text-sm text-stop">
            Live mode is on. This desk can prepare or broadcast swaps. Meme coins can go to zero. Risk limits stay on. This is not financial advice.
          </p>
        ) : null}
        {sheet.killed ? (
          <p className="mt-4 border border-stop px-3 py-2 text-sm text-stop">
            Kill switch is on. Buys and stops are halted, and open positions stay open. Clear it from the terminal with npm run reset-kill -- --i-mean-it.
          </p>
        ) : null}
        {notice ? <p className="mt-4 border border-ink px-3 py-2 text-sm">{notice}</p> : null}
        <Health desk={desk} />

        <Agents agents={desk.agents} control={desk.control} now={now} />

        <section className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[22px] leading-tight font-semibold tracking-tight">{sheet.chartTitle}</h2>
              <p className="mt-1 text-sm text-muted">{sheet.chartSubtitle}</p>
            </div>
            {sheet.sample ? null : (
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Account value range">
                {RANGES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={item.id === range}
                    className={`border px-2 py-1 text-[12px] font-medium tracking-[0.06em] ${item.id === range ? 'border-ink bg-mark' : 'border-ink bg-white'}`}
                    onClick={() => setRange(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="mt-4">
            <AccountChart
              points={sheet.points}
              markers={sheet.markers}
              startValue={sheet.startValue}
              startLabel={sheet.startLabel}
              yDomain={sheet.yDomain}
              yTicks={sheet.yTicks}
              xTicks={sheet.xTicks}
              unit={sheet.unit}
              smooth={sheet.smooth}
            />
            {sheet.markers.length > 0 ? <ChartLegend /> : null}
            {!sheet.sample && sheet.points.length > 0 && Number.isFinite(high) && Number.isFinite(low) ? (
              <p className="mt-2 text-xs text-muted tabular-nums">
                Start {sol(sheet.startValue)} SOL · High {sol(high)} · Low {sol(low)} · Trades today {desk.metrics.tradesToday}
              </p>
            ) : null}
          </div>
        </section>

        <section className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label="Account summary">
          {sheet.stats.map((stat) => (
            <div key={stat.label} className="border border-ink bg-paper px-3 py-3">
              <div className="text-[11px] font-medium tracking-[0.14em] text-muted uppercase">{stat.label}</div>
              <div className={`mt-2 text-[26px] leading-none font-semibold tracking-tight ${toneClass(stat.tone)}`}>{stat.value}</div>
            </div>
          ))}
        </section>

        {sheet.book.length > 0 ? (
          <section className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-6" aria-label="Book detail">
            {sheet.book.map((stat) => (
              <div key={stat.label} className="border border-ink bg-paper px-3 py-3">
                <div className="text-[11px] font-medium tracking-[0.14em] text-muted uppercase">{stat.label}</div>
                <div className={`mt-2 text-xl leading-none font-semibold tracking-tight ${toneClass(stat.tone)}`}>{stat.value}</div>
              </div>
            ))}
          </section>
        ) : null}

        <section className="mt-10 grid gap-10 lg:grid-cols-2">
          <div>
            <h2 className="text-[22px] font-semibold tracking-tight">Signal feed</h2>
            <div className="mt-3 overflow-x-auto">
              {sheet.sample ? <SampleSignals rows={sheet.signals} /> : <LiveSignals rows={sheet.signals} />}
            </div>
          </div>
          <div>
            {sheet.sample ? <SamplePositions rows={sheet.positions} /> : <Positions positions={desk.positions} closed={desk.closed} now={now} />}
          </div>
        </section>

        <Activity events={desk.events} live={(feed === 'wired' || feed === 'sample') && desk.control === 'running'} />

        <section className="mt-10 grid gap-10 lg:grid-cols-2">
          <div>
            <h2 className="text-[22px] font-semibold tracking-tight">{sheet.narrativeTitle}</h2>
            <p className="mt-3 max-w-xl text-sm leading-6">{sheet.narrative}</p>
          </div>
          <div>
            <h2 className="text-[22px] font-semibold tracking-tight">Rules it never breaks</h2>
            <dl className="mt-3">
              {RULES.map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-6 border-b border-line py-2.5 text-sm">
                  <dt>{label}</dt>
                  <dd className="shrink-0 font-medium tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <footer className="mt-10 max-w-3xl text-xs leading-5 text-muted">
          Meme coins are extremely high risk and most go to zero. Run in paper mode first, use a dedicated wallet with only what you can
          afford to lose, and never share private keys.
          {sheet.sample ? ' Every number on this page is sample data.' : ''} This is not financial advice.
        </footer>
      </div>
    </div>
  );
}

function Controls({
  modeLabel,
  live,
  paused,
  killed,
  onControl,
}: {
  modeLabel: string;
  live: boolean;
  paused: boolean;
  killed: boolean;
  onControl: (action: ControlAction) => void;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={`border bg-white px-3 py-2 text-[12px] font-medium tracking-[0.08em] ${live || killed ? 'border-stop text-stop' : 'border-ink'}`}>
        {modeLabel}
      </span>
      <span className="border border-ink bg-white px-3 py-2 text-[12px] font-medium tracking-[0.08em]">SOLANA</span>
      <button
        type="button"
        disabled={killed}
        className="border border-ink bg-white px-3 py-2 text-[12px] font-medium tracking-[0.08em] disabled:opacity-40"
        onClick={() => onControl(paused ? 'resume' : 'pause')}
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        disabled={killed}
        className="border border-stop bg-white px-3 py-2 text-[12px] font-medium tracking-[0.04em] text-stop disabled:opacity-60"
        onClick={() => {
          if (killed) return;
          if (!armed) {
            setArmed(true);
            return;
          }
          setArmed(false);
          onControl('kill');
        }}
      >
        {killed ? 'Stopped' : armed ? 'Confirm stop' : 'Emergency stop'}
      </button>
    </div>
  );
}

function LiveSignals({ rows }: { rows: SignalRow[] }) {
  return (
    <table className="w-full min-w-[420px] text-left text-sm">
      <thead>
        <tr className="text-[11px] tracking-[0.12em] text-muted uppercase">
          <th className="pr-4 pb-2 font-medium whitespace-nowrap">Token</th>
          <th className="pr-4 pb-2 font-medium whitespace-nowrap">Agent</th>
          <th className="pr-4 pb-2 font-medium whitespace-nowrap">What happened</th>
          <th className="pb-2 font-medium whitespace-nowrap">Verdict</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={4} className="border-t border-line py-3 text-muted">
              No signals yet.
            </td>
          </tr>
        ) : (
          rows.map((row, index) => (
            <tr key={`${row.token}-${row.note}-${index}`} className="border-t border-line">
              <td className="py-2.5 pr-3 font-semibold">{row.token}</td>
              <td className="py-2.5 pr-3">{row.source}</td>
              <td className="py-2.5 pr-3 text-muted">{row.note || '--'}</td>
              <td className="py-2.5">
                <VerdictChip verdict={row.verdict} />
              </td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

function SampleSignals({ rows }: { rows: SignalRow[] }) {
  return (
    <table className="w-full min-w-[520px] text-left text-sm">
      <thead>
        <tr className="text-[11px] tracking-[0.12em] text-muted uppercase">
          <th className="pb-2 font-medium">Token</th>
          <th className="pb-2 font-medium">Source</th>
          <th className="pb-2 font-medium">Liquidity</th>
          <th className="pb-2 font-medium">Top 10</th>
          <th className="pb-2 font-medium">AI</th>
          <th className="pb-2 font-medium">Verdict</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.token} className="border-t border-line">
            <td className="py-2.5 pr-3 font-semibold">{row.token}</td>
            <td className="py-2.5 pr-3">{row.source}</td>
            <td className="py-2.5 pr-3 tabular-nums">{row.liquidity}</td>
            <td className="py-2.5 pr-3 tabular-nums">{row.top10}</td>
            <td className="py-2.5 pr-3 tabular-nums">{row.ai}</td>
            <td className="py-2.5">
              <VerdictChip verdict={row.verdict} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SamplePositions({ rows }: { rows: PositionRow[] }) {
  return (
    <div>
      <h2 className="text-[22px] font-semibold tracking-tight">Open positions</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[460px] text-left text-sm">
          <thead>
            <tr className="text-[11px] tracking-[0.12em] text-muted uppercase">
              <th className="pb-2 font-medium">Token</th>
              <th className="pb-2 font-medium">Size</th>
              <th className="pb-2 font-medium">Entry</th>
              <th className="pb-2 font-medium">P&L</th>
              <th className="pb-2 font-medium">Exit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.token + row.entry} className="border-t border-line">
                <td className="py-2.5 pr-3 font-semibold">{row.token}</td>
                <td className="py-2.5 pr-3 tabular-nums">{row.size}</td>
                <td className="py-2.5 pr-3 tabular-nums">{row.entry}</td>
                <td className={`py-2.5 pr-3 font-medium tabular-nums ${toneClass(row.pnlTone)}`}>{row.pnl}</td>
                <td className="py-2.5">{row.exit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function VerdictChip({ verdict }: { verdict: Verdict }) {
  if (verdict === 'BUY') {
    return <span className="inline-block bg-mark px-1.5 py-0.5 text-[11px] font-bold tracking-wide">{verdict}</span>;
  }
  return <span className="inline-block border border-ink px-1.5 py-0.5 text-[11px] font-bold tracking-wide">{verdict}</span>;
}

function toneClass(tone: 'up' | 'down' | 'ink'): string {
  if (tone === 'up') return 'text-up';
  if (tone === 'down') return 'text-down';
  return 'text-ink';
}
