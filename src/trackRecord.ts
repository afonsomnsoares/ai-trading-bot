export interface TrackRow {
  at: string;
  mint: string;
  symbol: string;
  side: string;
  sol: number | null;
  priceUsd: number | null;
  signature: string;
  reason: string;
  pnlSol: number | null;
}

interface JournalLine {
  at?: string;
  type?: string;
  payload?: Record<string, unknown>;
}

/**
 * Live fills are the execution lines that carry a signature.
 * Paper fills have no signature and stay out of this export.
 */
export function trackRecordFromJournal(text: string): TrackRow[] {
  const rows: TrackRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed: JournalLine;
    try {
      parsed = JSON.parse(line) as JournalLine;
    } catch {
      continue;
    }
    if (parsed.type !== 'execution') continue;
    const payload = parsed.payload;
    const signature = textOf(payload?.signature);
    if (!signature) continue;
    const fill = record(payload?.fill);
    rows.push({
      at: parsed.at ?? '',
      mint: textOf(payload?.mint) ?? '',
      symbol: textOf(payload?.symbol) ?? '',
      side: textOf(fill?.side) ?? '',
      sol: numberOf(fill?.sol),
      priceUsd: numberOf(fill?.execPriceUsd),
      signature,
      reason: textOf(payload?.reason) ?? '',
      pnlSol: null,
    });
  }
  let cost = 0;
  return rows.map((row) => {
    if (row.side === 'buy' && row.sol !== null) cost += row.sol;
    if (row.side === 'sell' && row.sol !== null) {
      const pnl = row.sol - cost;
      cost = 0;
      return { ...row, pnlSol: Math.round(pnl * 1e9) / 1e9 };
    }
    return row;
  });
}

export function trackRecordCsv(rows: readonly TrackRow[]): string {
  const header = 'at,mint,symbol,side,sol,priceUsd,signature,reason,pnlSol';
  const body = rows.map((row) =>
    [row.at, row.mint, row.symbol, row.side, row.sol ?? '', row.priceUsd ?? '', row.signature, csv(row.reason), row.pnlSol ?? ''].join(
      ',',
    ),
  );
  return [header, ...body].join('\n');
}

function csv(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}
