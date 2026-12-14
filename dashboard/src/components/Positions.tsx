import { useState, type ReactNode } from 'react';
import { face, price, signedSol, sol, timeAgo, tone } from '../format';
import type { ClosedTradeRow, OpenPositionRow } from '../types';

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
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">{tab === 'open' ? 'Open positions' : 'Closed trades'}</h2>
        <div className="flex gap-2">
          <TabButton active={tab === 'open'} onClick={() => setTab('open')}>
            Open {positions.length}
          </TabButton>
          <TabButton active={tab === 'closed'} onClick={() => setTab('closed')}>
            Closed {closed.length}
          </TabButton>
        </div>
      </div>
      <div className="mt-3 overflow-x-auto">
        {tab === 'open' ? <OpenTable positions={positions} /> : <ClosedTable closed={closed} now={now} />}
      </div>
      {tab === 'open' && unmarked ? (
        <p className="mt-2 text-xs text-muted">Unrealized PnL stays blank until a price mark hits the feed.</p>
      ) : null}
    </div>
  );
}

function OpenTable({ positions }: { positions: OpenPositionRow[] }) {
  return (
    <table className="desk-table w-full min-w-[640px] text-left text-sm">
      <thead>
        <tr className="text-[11px] tracking-[0.12em] text-muted uppercase">
          <th className="pr-3 pb-2 font-medium">Token</th>
          <th className="pr-3 pb-2 font-medium">Size</th>
          <th className="pr-3 pb-2 font-medium">Entry</th>
          <th className="pr-3 pb-2 font-medium">Mark</th>
          <th className="pr-3 pb-2 font-medium">Unrealized</th>
          <th className="pr-3 pb-2 font-medium">P&L</th>
          <th className="pb-2 font-medium">Exit</th>
        </tr>
      </thead>
      <tbody>
        {positions.length === 0 ? (
          <tr>
            <td colSpan={7} className="border-t border-line py-3 text-muted">
              No open positions.
            </td>
          </tr>
        ) : (
          positions.map((position) => {
            const mood = tone(position.pnlSol);
            const color = mood === 'good' ? 'text-up' : mood === 'bad' ? 'text-down' : 'text-ink';
            return (
              <tr key={position.mint} className="border-t border-line">
                <td className="py-2.5 pr-3">
                  <div className={face(position.symbol, 'font-semibold')}>${position.symbol}</div>
                  <div className="text-xs text-muted">{shortMint(position.mint)}</div>
                </td>
                <td className="py-2.5 pr-3 font-mono tabular-nums">{sol(position.sizeSol)} SOL</td>
                <td className="py-2.5 pr-3 font-mono tabular-nums">{price(position.entryPriceUsd)}</td>
                <td className="py-2.5 pr-3 font-mono tabular-nums">{mark(position)}</td>
                <td className={`py-2.5 pr-3 font-mono tabular-nums ${color}`}>{signedSol(position.pnlSol)}</td>
                <td className={`py-2.5 pr-3 font-medium font-mono tabular-nums ${color}`}>
                  {position.pnlPct === null ? '--' : `${position.pnlPct > 0 ? '+' : ''}${position.pnlPct.toFixed(1)}%`}
                </td>
                <td className="py-2.5 font-mono tabular-nums">Stop −{Math.round(position.stopLossPct)}%</td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}

function ClosedTable({ closed, now }: { closed: ClosedTradeRow[]; now: number }) {
  return (
    <table className="desk-table w-full min-w-[420px] text-left text-sm">
      <thead>
        <tr className="text-[11px] tracking-[0.12em] text-muted uppercase">
          <th className="pr-3 pb-2 font-medium">Token</th>
          <th className="pr-3 pb-2 font-medium">Size</th>
          <th className="pr-3 pb-2 font-medium">When</th>
          <th className="pb-2 font-medium">Realized</th>
        </tr>
      </thead>
      <tbody>
        {closed.length === 0 ? (
          <tr>
            <td colSpan={4} className="border-t border-line py-3 text-muted">
              No closed trades yet.
            </td>
          </tr>
        ) : (
          closed.map((trade) => {
            const mood = tone(trade.pnlSol);
            const color = mood === 'good' ? 'text-up' : mood === 'bad' ? 'text-down' : 'text-ink';
            return (
              <tr key={trade.id} className="border-t border-line">
                <td className={`py-2.5 pr-3 ${face(trade.symbol, 'font-semibold')}`}>${trade.symbol}</td>
                <td className="py-2.5 pr-3 font-mono tabular-nums">{sol(trade.sizeSol)} SOL</td>
                <td className="py-2.5 pr-3 text-muted">{timeAgo(trade.at, now)}</td>
                <td className={`py-2.5 font-medium font-mono tabular-nums ${color}`}>{signedSol(trade.pnlSol)} SOL</td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`rounded-full border px-3 py-1 text-[12px] font-medium ${active ? 'border-ink bg-ink text-paper' : 'border-line bg-card text-muted'}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function mark(position: OpenPositionRow): string {
  if (position.pnlPct === null || !Number.isFinite(position.entryPriceUsd)) return '--';
  return price(position.entryPriceUsd * (1 + position.pnlPct / 100));
}

function shortMint(mint: string): string {
  if (mint.length <= 12) return mint;
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}
