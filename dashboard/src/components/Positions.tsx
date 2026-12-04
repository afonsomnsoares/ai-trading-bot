import { useState, type ReactNode } from 'react';
import { face, price, signedSol, sol, timeAgo, tone } from '../format';
import type { ClosedTradeRow, OpenPositionRow } from '../types';

const COIN = ['#f7931a', '#627eea', '#14f195', '#f3ba2f', '#2ec8e8', '#a78bfa', '#fb7185'];

export function Positions({
  positions,
  closed,
  now,
}: {
  positions: OpenPositionRow[];
  closed: ClosedTradeRow[];
  now: number;
}) {
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const unmarked = positions.some((position) => position.pnlSol === null);

  return (
    <section id="book" className="scroll-mt-20 rounded-xl border border-white/8 bg-panel">
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="text-[11px] font-medium tracking-[0.16em] text-faint uppercase">
          Positions ({tab === 'open' ? positions.length : closed.length})
        </h2>
        <div className="flex rounded-lg bg-black/30 p-0.5">
          <TabButton active={tab === 'open'} onClick={() => setTab('open')}>
            Open
          </TabButton>
          <TabButton active={tab === 'closed'} onClick={() => setTab('closed')}>
            Closed
          </TabButton>
        </div>
      </header>
      {tab === 'open' ? <OpenTable positions={positions} /> : <ClosedTable closed={closed} now={now} />}
      {tab === 'open' && unmarked ? (
        <p className="border-t border-white/6 px-4 py-2 text-[11px] text-faint">Unrealized PnL stays blank until a price mark hits the feed.</p>
      ) : null}
    </section>
  );
}

function OpenTable({ positions }: { positions: OpenPositionRow[] }) {
  if (positions.length === 0) {
    return <p className="border-t border-white/6 px-4 py-8 text-sm text-muted">No open positions.</p>;
  }
  return (
    <div className="table-scroll overflow-x-auto border-t border-white/6">
      <table className="w-full min-w-[680px] text-left">
        <thead>
          <tr className="text-[10px] tracking-[0.14em] text-faint uppercase">
            <th className="px-4 py-2 font-medium">Market</th>
            <th className="px-2 py-2 font-medium">Side</th>
            <th className="px-2 py-2 text-right font-medium">Size</th>
            <th className="px-2 py-2 text-right font-medium">Entry</th>
            <th className="px-2 py-2 text-right font-medium">Mark</th>
            <th className="px-2 py-2 text-right font-medium">Unrealized</th>
            <th className="px-4 py-2 text-right font-medium">PnL %</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position) => {
            const mood = tone(position.pnlSol);
            const color = mood === 'good' ? 'text-up' : mood === 'bad' ? 'text-down' : 'text-muted';
            return (
              <tr key={position.mint} className="border-t border-white/6 text-sm">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <Coin symbol={position.symbol} />
                    <div>
                      <div className={face(position.symbol, 'font-medium text-ink')}>{position.symbol}</div>
                      <div className="font-mono text-[10px] text-faint">{shortMint(position.mint)}</div>
                    </div>
                  </div>
                </td>
                <td className="px-2 py-3 font-medium text-up">Long</td>
                <td className="px-2 py-3 text-right font-mono text-ink tabular-nums">{sol(position.sizeSol)}</td>
                <td className="px-2 py-3 text-right font-mono text-ink tabular-nums">{price(position.entryPriceUsd)}</td>
                <td className="px-2 py-3 text-right font-mono text-ink tabular-nums">{mark(position)}</td>
                <td className={`px-2 py-3 text-right font-mono tabular-nums ${color}`}>{signedSol(position.pnlSol)}</td>
                <td className={`px-4 py-3 text-right font-mono tabular-nums ${color}`}>
                  {position.pnlPct === null ? '--' : `${position.pnlPct > 0 ? '+' : ''}${position.pnlPct.toFixed(2)}%`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ClosedTable({ closed, now }: { closed: ClosedTradeRow[]; now: number }) {
  if (closed.length === 0) {
    return <p className="border-t border-white/6 px-4 py-8 text-sm text-muted">No closed trades yet.</p>;
  }
  return (
    <div className="table-scroll overflow-x-auto border-t border-white/6">
      <table className="w-full min-w-[560px] text-left">
        <thead>
          <tr className="text-[10px] tracking-[0.14em] text-faint uppercase">
            <th className="px-4 py-2 font-medium">Market</th>
            <th className="px-2 py-2 font-medium">Side</th>
            <th className="px-2 py-2 text-right font-medium">Size</th>
            <th className="px-2 py-2 text-right font-medium">Time</th>
            <th className="px-4 py-2 text-right font-medium">Realized</th>
          </tr>
        </thead>
        <tbody>
          {closed.map((trade) => {
            const mood = tone(trade.pnlSol);
            const color = mood === 'good' ? 'text-up' : mood === 'bad' ? 'text-down' : 'text-muted';
            return (
              <tr key={trade.id} className="border-t border-white/6 text-sm">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <Coin symbol={trade.symbol} />
                    <span className={face(trade.symbol, 'font-medium text-ink')}>{trade.symbol}</span>
                  </div>
                </td>
                <td className="px-2 py-3 font-medium text-muted">Sell</td>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{sol(trade.sizeSol)}</td>
                <td className="px-2 py-3 text-right font-mono text-[12px] text-faint">{timeAgo(trade.at, now)}</td>
                <td className={`px-4 py-3 text-right font-mono tabular-nums ${color}`}>{signedSol(trade.pnlSol)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`h-7 rounded-md px-2.5 text-xs ${active ? 'bg-white/10 text-ink' : 'text-faint hover:text-ink'}`} onClick={onClick}>
      {children}
    </button>
  );
}

function Coin({ symbol }: { symbol: string }) {
  let hash = 0;
  for (const char of symbol) hash += char.charCodeAt(0);
  const color = COIN[hash % COIN.length] ?? '#2ec8e8';
  const letter = symbol.trim().slice(0, 1).toUpperCase() || '?';
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-[#071018]" style={{ background: color }}>
      {letter}
    </span>
  );
}

function mark(position: OpenPositionRow): string {
  if (position.pnlPct === null) return '--';
  return price(position.entryPriceUsd * (1 + position.pnlPct / 100));
}

function shortMint(mint: string): string {
  if (mint.length <= 12) return mint;
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}
