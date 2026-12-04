import type { DeskSnapshot } from '../types';

export function Health({ desk }: { desk: DeskSnapshot }) {
  const sources = (desk.sourceHealth ?? []).filter((row) => !row.ok);
  const kills = desk.killSummary ?? [];
  const pending = desk.pending ?? [];
  if (sources.length === 0 && kills.length === 0 && pending.length === 0) return null;

  return (
    <section className="mx-3 mt-3 rounded-xl border border-white/8 bg-panel px-4 py-3">
      <h2 className="text-[11px] font-medium tracking-[0.16em] text-faint uppercase">Desk health</h2>
      {sources.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {sources.map((row) => (
            <li key={`${row.source}:${row.detail}`} className="text-[12px] text-down">
              <span className="font-medium uppercase">{row.source}</span>
              <span className="text-muted"> {row.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {kills.length > 0 ? (
        <p className="mt-2 text-[12px] text-muted">
          Top kills:{' '}
          {kills.map((row) => (
            <span key={row.rule} className="mr-2 inline-block rounded bg-white/8 px-1.5 py-0.5 font-mono text-[11px] text-ink">
              {row.rule} {row.count}
            </span>
          ))}
        </p>
      ) : null}
      {pending.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {pending.map((row) => (
            <li key={`${row.kind}:${row.mint}:${row.signature ?? ''}`} className="font-mono text-[12px] text-cyan">
              {row.kind === 'confirming' ? 'Confirming' : 'Unsigned'} {row.symbol}
              {row.signature ? ` ${row.signature.slice(0, 8)}…` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
