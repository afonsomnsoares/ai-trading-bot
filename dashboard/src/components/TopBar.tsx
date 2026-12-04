import { useEffect, useState, type ReactNode } from 'react';
import { unrealizedSol } from '../data/curve';
import { signedSol, sol, tone } from '../format';
import type { ControlAction, DeskSnapshot } from '../types';
import { Logo } from './Sidebar';

export function TopBar({
  desk,
  sample,
  notice,
  onControl,
}: {
  desk: DeskSnapshot;
  sample: boolean;
  notice: string | null;
  onControl: (action: ControlAction) => void;
}) {
  const [armKill, setArmKill] = useState(false);
  const unrealized = unrealizedSol(desk.positions);
  const killed = desk.control === 'killed';
  const paused = desk.control === 'paused';
  const live = desk.mode === 'live';
  const dayPct = changePct(desk.equitySol, desk.dailyPnlSol);

  useEffect(() => {
    if (!armKill) return;
    const timer = setTimeout(() => setArmKill(false), 4000);
    return () => clearTimeout(timer);
  }, [armKill]);

  return (
    <header className="sticky top-0 z-20 border-b border-white/6 bg-void/95 backdrop-blur-md">
      <div className="flex h-16 items-center gap-4 px-4 lg:gap-8 lg:px-5">
        <Logo />
        <div className="hidden h-8 w-px bg-white/10 sm:block" />
        <Mode live={live} running={desk.control === 'running'} />
        <div className="ml-auto hidden items-start gap-8 md:flex">
          <Figure
            label="Total equity"
            value={`${sol(desk.equitySol)} SOL`}
            detail={
              <span className={toneClass(tone(desk.dailyPnlSol))}>
                24H {signedSol(desk.dailyPnlSol)}
                {dayPct === null ? '' : ` (${dayPct > 0 ? '+' : ''}${dayPct.toFixed(2)}%)`}
              </span>
            }
          />
          <Figure label="Unrealized PnL" value={`${signedSol(unrealized)} SOL`} valueClass={toneClass(tone(unrealized))} />
          <Figure
            label="Daily PnL"
            value={`${signedSol(desk.dailyPnlSol)} SOL`}
            valueClass={toneClass(tone(desk.dailyPnlSol))}
            detail={dayPct === null ? null : <span className={toneClass(tone(desk.dailyPnlSol))}>({dayPct > 0 ? '+' : ''}{dayPct.toFixed(2)}%)</span>}
          />
        </div>
        <div className="ml-auto md:ml-0">
          <Actions
            killed={killed}
            paused={paused}
            sample={sample}
            armKill={armKill}
            onArm={() => setArmKill(true)}
            onControl={(action) => {
              setArmKill(false);
              onControl(action);
            }}
          />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3 border-t border-white/6 px-4 py-2.5 md:hidden">
        <Figure label="Equity" value={`${sol(desk.equitySol)}`} />
        <Figure label="Unrealized" value={signedSol(unrealized)} valueClass={toneClass(tone(unrealized))} />
        <Figure label="Daily" value={signedSol(desk.dailyPnlSol)} valueClass={toneClass(tone(desk.dailyPnlSol))} />
      </div>
      {live ? (
        <p className="border-t border-down bg-down/20 px-4 py-2 text-sm font-medium text-ink">
          Live mode is on. This desk can prepare or broadcast swaps. Meme coins can go to zero. Risk limits stay on. This is not financial advice.
        </p>
      ) : null}
      {notice ? (
        <p className="border-t border-down/30 bg-down/10 px-4 py-2 text-sm text-down" role="status">
          {notice}
        </p>
      ) : null}
    </header>
  );
}

function Mode({ live, running }: { live: boolean; running: boolean }) {
  return (
    <div className="hidden sm:block">
      <div className="text-[10px] tracking-[0.16em] text-faint uppercase">Mode</div>
      <div className="mt-1 flex items-center gap-2 text-sm font-medium text-ink">
        <span className={`h-2 w-2 rounded-full ${running ? 'bg-up' : live ? 'bg-down' : 'bg-cyan'}`} />
        {live ? 'LIVE' : 'PAPER'}
      </div>
    </div>
  );
}

function Figure({
  label,
  value,
  detail,
  valueClass = 'text-ink',
}: {
  label: string;
  value: string;
  detail?: ReactNode;
  valueClass?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] tracking-[0.16em] text-faint uppercase">{label}</div>
      <div className={`mt-0.5 truncate font-mono text-sm font-medium tabular-nums ${valueClass}`}>{value}</div>
      {detail ? <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums">{detail}</div> : null}
    </div>
  );
}

function Actions({
  killed,
  paused,
  sample,
  armKill,
  onArm,
  onControl,
}: {
  killed: boolean;
  paused: boolean;
  sample: boolean;
  armKill: boolean;
  onArm: () => void;
  onControl: (action: ControlAction) => void;
}) {
  if (killed && !sample) {
    return (
      <div className="text-right">
        <div className="text-sm font-medium text-down">Kill locked</div>
        <p className="text-[11px] text-faint">The page cannot clear it.</p>
      </div>
    );
  }

  if (killed) {
    return (
      <button type="button" className="h-9 rounded-lg bg-up px-3.5 text-sm font-semibold text-[#05210f] hover:brightness-110" onClick={() => onControl('resume')}>
        Reset
      </button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        className="h-9 rounded-lg bg-up px-3.5 text-sm font-semibold text-[#05210f] hover:brightness-110"
        onClick={() => onControl(paused ? 'resume' : 'pause')}
      >
        {paused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        aria-pressed={armKill}
        className={`h-9 rounded-lg px-3 text-sm font-medium ${
          armKill ? 'bg-down/15 text-down' : 'border border-white/10 text-muted hover:border-down/40 hover:text-down'
        }`}
        onClick={() => {
          if (!armKill) {
            onArm();
            return;
          }
          onControl('kill');
        }}
      >
        {armKill ? 'Confirm' : 'Kill'}
      </button>
    </div>
  );
}

function changePct(equity: number | null, delta: number | null): number | null {
  if (equity === null || delta === null) return null;
  const base = equity - delta;
  if (!Number.isFinite(base) || base === 0) return null;
  return (delta / base) * 100;
}

function toneClass(mood: 'good' | 'bad' | 'muted'): string {
  if (mood === 'good') return 'text-up';
  if (mood === 'bad') return 'text-down';
  return 'text-muted';
}
