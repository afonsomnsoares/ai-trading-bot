import { useEffect, useState } from 'react';
import { downloadJournal } from '../data/client';
import { buildCurve, RANGES, sliceCurve, unrealizedSol, type RangeKey } from '../data/curve';
import type { DeskFeed } from '../data/useDesk';
import { face, signedSol, sol, timeAgo } from '../format';
import type { ActivityItem, AgentId, ControlAction, DeskSnapshot } from '../types';

const STAGES: Array<{ id: AgentId; name: string }> = [
  { id: 'scout', name: 'Scout' },
  { id: 'filter', name: 'Filter' },
  { id: 'analyst', name: 'Analyst' },
  { id: 'risk', name: 'Risk' },
  { id: 'executor', name: 'Book' },
];

const RULES: Record<string, string> = {
  mint_valid: 'mint',
  mint_authority_revoked: 'mint authority',
  freeze_authority_revoked: 'freeze authority',
  decimals_known: 'decimals',
  lp_burned_or_locked: 'liquidity lock',
  min_liquidity: 'liquidity',
  max_top10_holders: 'top 10',
  max_bundle_pct: 'bundle',
  min_volume: 'volume',
  token_age: 'age',
  min_unique_buyers: 'unique buyers',
  honeypot: 'honeypot',
  dev_sold: 'dev sold',
  denylist: 'denylist',
};

const FLOOR_LIMIT = 14;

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
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const windowMs = RANGES.find((item) => item.id === range)?.ms ?? RANGES[2]?.ms ?? 0;
  const points = sliceCurve(buildCurve(desk, sample), windowMs).map((point) => point.equity);
  const stats = readSeries(points);
  const tracks = buildTracks(desk);
  const visible = tracks.slice(0, FLOOR_LIMIT);
  const hidden = tracks.length - visible.length;
  const live = desk.mode === 'live';
  const paused = desk.control === 'paused';
  const killed = desk.control === 'killed';
  const running = !paused && !killed && (feed === 'wired' || feed === 'sample');
  const down = (desk.sourceHealth ?? []).filter((source) => !source.ok);
  const unrealized = unrealizedSol(desk.positions);

  return (
    <div className={`floor${live ? ' is-live' : ''}${killed ? ' is-killed' : ''}${paused ? ' is-paused' : ''}`}>
      <header className="mast">
        <div className="mast-left">
          <span className="brand">Desk</span>
          <span>Solana</span>
          {sample ? <span className="sample-flag">Sample data</span> : null}
          <span className={running ? 'pulse on' : 'pulse'} aria-hidden />
        </div>
        <p
          className={down.length > 0 ? 'mast-health is-down' : 'mast-health'}
          title={down.map((source) => `${source.source}: ${source.detail}`).join('\n')}
        >
          {(desk.sourceHealth ?? []).length === 0
            ? 'Sources have not reported'
            : (desk.sourceHealth ?? []).map((source) => `${source.source} ${source.ok ? 'up' : 'down'}`).join('  ·  ')}
          <span className="mast-age"> · {timeAgo(desk.updatedAt, now)}</span>
        </p>
      </header>

      {live ? (
        <p className="banner banner-live">Live mode. This desk can prepare or broadcast swaps. Meme coins can go to zero. This is not financial advice.</p>
      ) : null}
      {killed ? <p className="banner banner-kill">{killCopy(desk)}</p> : null}
      {notice ? <p className="banner banner-note">{notice}</p> : null}

      <section className="instrument" aria-label="Account equity">
        {points.length >= 2 ? <Horizon points={points} /> : <p className="horizon-wait">Waiting for a mark</p>}
        <div className="instrument-shade" aria-hidden />
        <div className="ranges" role="tablist" aria-label="Equity range">
          {RANGES.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={item.id === range} onClick={() => setRange(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="instrument-body">
          <p className="eyebrow">
            {desk.equityBasis === 'cash' ? 'Cash' : desk.equityBasis === 'cost' ? 'Cost' : 'Marked'} equity
          </p>
          <div className="equity-row">
            <p className="equity">{desk.equitySol === null ? '—' : sol(desk.equitySol)}</p>
            <div className="equity-side">
              <span className="unit">SOL</span>
              <span className={`day ${toneClass(toneOf(desk.dailyPnlSol))}`}>
                {desk.dailyPnlSol === null ? 'No day mark' : `${signedSol(desk.dailyPnlSol)} today`}
              </span>
            </div>
          </div>
          <dl className="facts">
            <Fact label="Return" value={signedPct(stats.ret)} tone={toneOf(stats.ret)} />
            <Fact label="High" value={stats.high === null ? '—' : sol(stats.high)} tone="ink" />
            <Fact label="Low" value={stats.low === null ? '—' : sol(stats.low)} tone="ink" />
            <Fact label="Win rate" value={desk.metrics.winRate === null ? '—' : `${Math.round(desk.metrics.winRate)}%`} tone="ink" />
            <Fact label="Unrealized" value={unrealized === null ? '—' : `${signedSol(unrealized)} SOL`} tone={toneOf(unrealized)} />
            <Fact label="Open risk" value={desk.metrics.openRiskPct === null ? '—' : `${desk.metrics.openRiskPct.toFixed(1)}%`} tone="ink" />
          </dl>
        </div>
      </section>

      <section className="machine" aria-label="Mint floor">
        <div className="cols stage-head">
          <p className="logger">
            Logger · {agentOf(desk, 'logger')?.lastAction ?? 'Waiting'} · {timeAgo(agentOf(desk, 'logger')?.lastAt ?? null, now)}
          </p>
          <div className="stages">
            {STAGES.map((stage) => {
              const agent = agentOf(desk, stage.id);
              return (
                <div key={stage.id} className={agent?.state === 'working' ? 'stage is-hot' : 'stage'}>
                  <span className="stage-name">{stage.name}</span>
                  <span className="stage-action" title={agent?.lastAction ?? ''}>
                    {agent?.lastAction ?? 'Waiting'}
                  </span>
                </div>
              );
            })}
          </div>
          <span className="mark-label">PnL</span>
        </div>
        {(desk.killSummary ?? []).length > 0 ? (
          <p className="kills">
            {(desk.killSummary ?? []).slice(0, 6).map((row) => (
              <span key={row.rule}>
                {RULES[row.rule] ?? row.rule.replaceAll('_', ' ')} <b>{row.count}</b>
              </span>
            ))}
          </p>
        ) : null}
        <ol className="tracks">
          {visible.length === 0 ? (
            <li className="track cols">
              <p className="symbol symbol-dead">No mints yet</p>
              <p className="reason">The floor fills when Scout lists a coin and the later stages keep or kill it.</p>
            </li>
          ) : (
            visible.map((track, index) => (
              <li
                key={track.key}
                className={`track cols${track.dead ? ' is-dead' : ' is-alive'}${index === 0 ? ' is-latest' : ''}`}
                aria-label={`${track.symbol}, ${track.dead ? 'stopped' : 'through'}. ${track.reason}`}
              >
                <div className="token">
                  <span className={face(track.symbol, track.dead ? 'symbol symbol-dead' : 'symbol symbol-live')}>{track.symbol}</span>
                  <p className="reason">{track.reason}</p>
                  <time className="when" dateTime={track.at}>
                    {timeAgo(track.at, now)}
                  </time>
                </div>
                <div className="rail" style={{ ['--stage' as string]: track.stage }} aria-hidden>
                  <span className="rail-line" />
                  {[0, 1, 2, 3, 4].map((node) => {
                    const reached = node <= track.stage;
                    const broke = track.dead && node === track.stage;
                    return <span key={node} className={broke ? 'node break' : reached ? 'node on' : 'node'} />;
                  })}
                </div>
                <div className="mark">
                  {track.pnl ? <span className={`pnl ${toneClass(track.pnlTone)}`}>{track.pnl}</span> : null}
                  {track.size ? <span className="size">{track.size}</span> : null}
                </div>
              </li>
            ))
          )}
          {hidden > 0 ? <li className="more">{hidden} older mints stay off this floor.</li> : null}
          <li className="colophon">
            {floorLine(desk)} Hard kills stay hard. A later stage cannot overrule mint authority, freeze authority, or liquidity that is not burned or locked.
            {sample ? ' Every number on this floor is sample data.' : ''} Meme coins can go to zero. This is not financial advice.
          </li>
        </ol>
      </section>

      <Dock
        live={live}
        paused={paused}
        killed={killed}
        profile={desk.profile ?? 'conservative'}
        sample={sample}
        onControl={onControl}
      />
    </div>
  );
}

function Fact({ label, value, tone }: { label: string; value: string; tone: 'up' | 'down' | 'ink' }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={toneClass(tone)}>{value}</dd>
    </div>
  );
}

function Horizon({ points }: { points: number[] }) {
  const width = 1200;
  const height = 420;
  let min = Math.min(...points);
  let max = Math.max(...points);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.22;
  min -= pad;
  max += pad;
  const xOf = (index: number) => (index / Math.max(1, points.length - 1)) * width;
  const yOf = (value: number) => height - ((value - min) / (max - min)) * height * 0.62 - height * 0.22;
  const line = points.map((value, index) => `${index === 0 ? 'M' : 'L'} ${xOf(index).toFixed(1)} ${yOf(value).toFixed(1)}`).join(' ');
  const last = points.length - 1;
  const area = `${line} L ${xOf(last).toFixed(1)} ${height} L 0 ${height} Z`;
  const endX = xOf(last);
  const endY = yOf(points[last] ?? min);

  return (
    <svg className="horizon" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id="horizon-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ff4d1c" stopOpacity="0.42" />
          <stop offset="72%" stopColor="#ff4d1c" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#horizon-fill)" />
      <path d={line} fill="none" stroke="#ff4d1c" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <circle cx={endX} cy={endY} r="5" fill="#ff4d1c" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Dock({
  live,
  paused,
  killed,
  profile,
  sample,
  onControl,
}: {
  live: boolean;
  paused: boolean;
  killed: boolean;
  profile: 'conservative' | 'balanced' | 'early';
  sample: boolean;
  onControl: (action: ControlAction) => void;
}) {
  const [armed, setArmed] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const profileLabel = profile === 'early' ? 'Early' : profile === 'balanced' ? 'Balanced' : 'Conservative';

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <aside className={`dock${live ? ' dock-live' : ''}`} aria-label="Desk controls">
      <p className={live ? 'dock-mode is-live' : 'dock-mode is-paper'}>{live ? 'Live' : 'Paper'}</p>
      <p
        className="dock-profile"
        title={
          profile === 'early'
            ? 'Early can buy a bonding curve before LP burn is proven, at a smaller size, after a honeypot quote.'
            : profile === 'balanced'
              ? 'Balanced can buy a curve only after it is most of the way to graduation.'
              : 'Conservative waits for LP burned or locked, unless curve entry is explicitly allowed.'
        }
      >
        {profileLabel}
      </p>
      <p className={killed ? 'dock-state is-killed' : 'dock-state'}>{killed ? 'Killed' : paused ? 'Paused' : 'Running'}</p>
      <button type="button" disabled={killed} onClick={() => onControl(paused ? 'resume' : 'pause')}>
        {paused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        className={armed ? 'stop is-armed' : 'stop'}
        disabled={killed}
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
      {sample ? null : (
        <button
          type="button"
          onClick={() => {
            setExportError(null);
            void downloadJournal().catch((error: unknown) => {
              setExportError(error instanceof Error ? error.message : 'Export failed');
            });
          }}
        >
          Export journal
        </button>
      )}
      {exportError ? <p className="dock-error">{exportError}</p> : null}
    </aside>
  );
}

interface Track {
  key: string;
  symbol: string;
  stage: number;
  dead: boolean;
  reason: string;
  at: string;
  pnl: string | null;
  pnlTone: 'up' | 'down' | 'ink';
  size: string | null;
}

function buildTracks(desk: DeskSnapshot): Track[] {
  const bySymbol = new Map<string, Track>();

  const ensure = (symbol: string, at: string): Track => {
    const key = symbol.trim().toUpperCase() || 'UNKNOWN';
    const existing = bySymbol.get(key);
    if (existing) return existing;
    const created: Track = {
      key,
      symbol: key === 'UNKNOWN' ? 'Unknown' : key,
      stage: 0,
      dead: false,
      reason: '',
      at,
      pnl: null,
      pnlTone: 'ink',
      size: null,
    };
    bySymbol.set(key, created);
    return created;
  };

  const chronological = [...desk.events].reverse();
  for (const event of chronological) {
    if (isScoutListing(event)) continue;
    const row = ensure(event.title, event.at);
    row.at = event.at;
    if (event.kind === 'filtered') {
      row.stage = 1;
      row.dead = true;
      row.reason = event.detail;
    } else if (event.kind === 'skipped') {
      row.stage = 2;
      row.dead = true;
      row.reason = event.detail;
    } else if (event.kind === 'scored') {
      row.stage = 3;
      row.dead = true;
      row.reason = event.detail;
    } else if (event.kind === 'traded') {
      row.stage = 4;
      row.dead = false;
      row.reason = event.detail;
    }
  }

  for (const trade of desk.closed) {
    const row = bySymbol.get(trade.symbol.trim().toUpperCase());
    if (!row) continue;
    if (row.pnl === null && trade.pnlSol !== null) {
      row.pnl = signedSol(trade.pnlSol);
      row.pnlTone = toneOf(trade.pnlSol);
    }
    if (!row.size) row.size = `${sol(trade.sizeSol)} SOL`;
  }

  for (const pending of desk.pending ?? []) {
    const row = ensure(pending.symbol, desk.updatedAt);
    if (row.stage < 4) row.stage = 4;
    row.dead = false;
    if (!row.reason) row.reason = pending.kind === 'confirming' ? 'Waiting for confirmation.' : 'Unsigned. Not broadcast.';
  }

  for (const position of desk.positions) {
    const row = ensure(position.symbol, desk.updatedAt);
    row.stage = 4;
    row.dead = false;
    row.pnl = position.pnlSol === null ? null : signedSol(position.pnlSol);
    row.pnlTone = toneOf(position.pnlSol);
    row.size = `${sol(position.sizeSol)} SOL`;
    if (!row.reason) row.reason = `Stop −${Math.round(position.stopLossPct)}%`;
  }

  return [...bySymbol.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function isScoutListing(event: ActivityItem): boolean {
  return event.kind === 'skipped' && event.title === 'Scout';
}

function agentOf(desk: DeskSnapshot, id: AgentId) {
  return desk.agents.find((agent) => agent.id === id);
}

function floorLine(desk: DeskSnapshot): string {
  if (desk.positions.length > 0) {
    return `Open book: ${desk.positions.map((position) => position.symbol).join(', ')}.`;
  }
  const top = desk.killSummary?.[0];
  const because = top ? ` Most kills are ${RULES[top.rule] ?? top.rule.replaceAll('_', ' ')}.` : '';
  return `Nothing is in the book.${because}`;
}

function killCopy(desk: DeskSnapshot): string {
  if (desk.onKill === 'flatten') {
    return 'Kill switch is on. New buys are blocked, and marked positions are sent as full sells. Clear it from the terminal with npm run reset-kill -- --i-mean-it.';
  }
  if (desk.onKill === 'stops') {
    return 'Kill switch is on. New buys are blocked. Stops still run. Clear it from the terminal with npm run reset-kill -- --i-mean-it.';
  }
  return 'Kill switch is on. Buys and stops are halted, and open positions stay open. Clear it from the terminal with npm run reset-kill -- --i-mean-it.';
}

function readSeries(points: number[]): { ret: number | null; high: number | null; low: number | null } {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return { ret: null, high: null, low: null };
  let high = first;
  let low = first;
  let peak = first;
  let dip = 0;
  for (const value of points) {
    high = Math.max(high, value);
    low = Math.min(low, value);
    peak = Math.max(peak, value);
    if (peak > 0) dip = Math.min(dip, ((value - peak) / peak) * 100);
  }
  const ret = points.length < 2 || first === 0 ? null : ((last - first) / Math.abs(first)) * 100;
  return { ret, high, low: points.length < 2 ? null : low === high ? null : dip === 0 ? low : low };
}

function signedPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const body = `${Math.abs(value).toFixed(1)}%`;
  if (value > 0) return `+${body}`;
  if (value < 0) return `-${body}`;
  return body;
}

function toneOf(value: number | null): 'up' | 'down' | 'ink' {
  if (value === null || value === 0) return 'ink';
  return value > 0 ? 'up' : 'down';
}

function toneClass(tone: 'up' | 'down' | 'ink'): string {
  if (tone === 'up') return 'up';
  if (tone === 'down') return 'down';
  return 'ink';
}
