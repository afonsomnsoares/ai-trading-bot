import { useState } from 'react';
import { downloadJournal } from '../data/client';
import type { DeskSnapshot } from '../types';

const RULES: Record<string, string> = {
  mint_valid: 'mint',
  mint_authority_revoked: 'mint authority',
  freeze_authority_revoked: 'freeze authority',
  decimals_known: 'decimals',
  lp_burned_or_locked: 'LP',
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

export function Health({ desk, sample }: { desk: DeskSnapshot; sample: boolean }) {
  const sources = desk.sourceHealth ?? [];
  const down = sources.filter((row) => !row.ok);
  const kills = desk.killSummary ?? [];
  const pending = desk.pending ?? [];
  const [exportError, setExportError] = useState<string | null>(null);
  if (down.length === 0 && kills.length === 0 && pending.length === 0 && sources.length === 0 && sample) return null;

  return (
    <section className="panel px-4 py-3" aria-label="Desk health">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[11px] font-medium tracking-[0.14em] text-muted uppercase">Desk health</h2>
        {sample ? null : (
          <button
            type="button"
            className="rounded-full border border-line bg-card px-3 py-1 text-[12px] font-medium text-ink"
            onClick={() => {
              setExportError(null);
              void downloadJournal().catch((error: unknown) => {
                setExportError(error instanceof Error ? error.message : 'export failed');
              });
            }}
          >
            Export journal
          </button>
        )}
      </div>
      {exportError ? <p className="mt-2 text-xs text-down">{exportError}</p> : null}
      {sources.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {sources.map((row) => (
            <li key={`${row.source}:${row.detail}`}>
              <span className={`inline-block rounded-full px-2.5 py-1 text-xs ${row.ok ? 'border border-line bg-card' : 'bg-stop/10 text-down'}`}>
                <span className="font-semibold uppercase">{row.source}</span> {row.ok ? 'up' : 'down'}
              </span>
              {row.ok ? null : <p className="mt-1 text-xs break-all text-down">{row.detail}</p>}
            </li>
          ))}
        </ul>
      ) : null}
      {kills.length > 0 ? (
        <p className="mt-3 text-sm">
          <span className="text-muted">Top kills </span>
          {kills.map((row) => (
            <span key={row.rule} title={row.rule} className="mr-2 inline-block rounded-full border border-line bg-card px-2 py-0.5 text-xs text-muted">
              {RULES[row.rule] ?? row.rule.replaceAll('_', ' ')} <span className="font-mono text-ink tabular-nums">{row.count}</span>
            </span>
          ))}
        </p>
      ) : null}
      {pending.length > 0 ? (
        <ul className="mt-3 space-y-1 text-sm">
          {pending.map((row) => (
            <li key={`${row.kind}:${row.mint}:${row.signature ?? ''}`}>
              <span className="font-semibold">{row.kind === 'confirming' ? 'Confirming' : 'Unsigned'}</span> ${row.symbol}
              {row.signature ? <span className="text-muted"> {row.signature.slice(0, 8)}…</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
