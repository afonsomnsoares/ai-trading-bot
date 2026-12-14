import type { JsonClient } from '../net/http.js';
import { WSOL_MINT, type TokenCandidate } from '../types.js';
import { asRecord, looksLikeAddress, num, str } from '../util.js';
import type { MarketSource } from './index.js';

export interface WatchedSwap {
  mint: string;
  wallet: string;
  side: 'buy' | 'sell';
  symbol?: string;
  atMs?: number;
}

/**
 * Buys by watched wallets become candidates. A hit is not an approval and does not skip the filter.
 */
export function copyBuyCandidates(
  swaps: readonly WatchedSwap[],
  wallets: readonly string[],
  now: number,
): TokenCandidate[] {
  const allowed = new Set(wallets);
  const byMint = new Map<string, { symbol: string; wallets: Set<string>; atMs: number }>();
  for (const swap of swaps) {
    if (swap.side !== 'buy' || !allowed.has(swap.wallet) || !looksLikeAddress(swap.mint)) continue;
    let row = byMint.get(swap.mint);
    if (!row) {
      const symbol = swap.symbol?.trim();
      row = { symbol: symbol || swap.mint.slice(0, 4), wallets: new Set(), atMs: swap.atMs ?? now };
      byMint.set(swap.mint, row);
    }
    row.wallets.add(swap.wallet);
  }
  const out: TokenCandidate[] = [];
  for (const [mint, row] of byMint) {
    out.push({
      mint,
      symbol: row.symbol,
      name: row.symbol,
      source: 'copy',
      createdAtMs: row.atMs,
      copyTradeHits: row.wallets.size,
    });
  }
  return out;
}

/**
 * Reads token-balance changes on a jsonParsed transaction.
 * An unfamiliar shape is no swap, not a guessed buy.
 */
export function buysFromParsedTransaction(tx: unknown, wallet: string): WatchedSwap[] {
  const parsed = parsedTransaction(tx);
  if (!parsed) return [];
  const pre = parsed.meta.preTokenBalances;
  const post = parsed.meta.postTokenBalances;
  if (!Array.isArray(pre) && !Array.isArray(post)) return [];
  const totals = new Map<string, { before: bigint; after: bigint }>();
  const order: string[] = [];
  const add = (rows: unknown[], field: 'before' | 'after'): void => {
    for (const row of rows) {
      const balance = parseBalance(row);
      if (!balance || balance.owner !== wallet || balance.mint === WSOL_MINT) continue;
      let entry = totals.get(balance.mint);
      if (!entry) {
        entry = { before: 0n, after: 0n };
        totals.set(balance.mint, entry);
        order.push(balance.mint);
      }
      entry[field] += balance.raw;
    }
  };
  add(Array.isArray(pre) ? pre : [], 'before');
  add(Array.isArray(post) ? post : [], 'after');
  const atMs = atMsFrom(parsed.blockTime);
  const swaps: WatchedSwap[] = [];
  for (const mint of order) {
    const entry = totals.get(mint);
    if (!entry || entry.after === entry.before) continue;
    swaps.push({
      mint,
      wallet,
      side: entry.after > entry.before ? 'buy' : 'sell',
      atMs,
    });
  }
  return swaps;
}

/**
 * Watched-wallet discovery. Empty watchlist discovers nothing.
 * HTTP and RPC failures throw so the scout records a source error instead of a fake buy.
 */
export class CopyTradeSource implements MarketSource {
  id = 'copy' as const;

  constructor(
    private readonly http: JsonClient,
    private readonly rpcUrl: string,
    private readonly wallets: readonly string[],
  ) {}

  async discover(limit: number): Promise<TokenCandidate[]> {
    if (this.wallets.length === 0) return [];
    const swaps: WatchedSwap[] = [];
    for (const wallet of this.wallets.slice(0, 3)) {
      const listed = await this.rpc('getSignaturesForAddress', [wallet, { limit: 5 }]);
      for (const signature of readSignatures(listed).slice(0, 5)) {
        const tx = await this.rpc('getTransaction', [
          signature,
          { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
        ]);
        swaps.push(...buysFromParsedTransaction(tx, wallet));
      }
    }
    return copyBuyCandidates(swaps, this.wallets, Date.now()).slice(0, limit);
  }

  private async rpc(method: string, params: unknown[]): Promise<unknown> {
    const body = await this.http.postJson(this.rpcUrl, {
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    });
    const record = asRecord(body);
    if (!record) throw new Error(`rpc ${method} returned an unfamiliar body`);
    if (record.error != null) {
      throw new Error(str(asRecord(record.error)?.message) ?? `rpc ${method} failed`);
    }
    if (!('result' in record)) throw new Error(`rpc ${method} returned an unfamiliar body`);
    return record.result;
  }
}

function parsedTransaction(tx: unknown): { meta: Record<string, unknown>; blockTime: unknown } | undefined {
  const root = asRecord(tx);
  if (!root) return undefined;
  const direct = asRecord(root.meta);
  if (direct) return { meta: direct, blockTime: root.blockTime };
  const result = asRecord(root.result);
  const nested = asRecord(result?.meta);
  if (!result || !nested) return undefined;
  return { meta: nested, blockTime: result.blockTime };
}

function parseBalance(value: unknown): { mint: string; owner: string; raw: bigint } | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const mint = str(row.mint);
  const owner = str(row.owner);
  const raw = rawAmount(row.uiTokenAmount);
  if (!mint || !owner || raw === undefined) return undefined;
  return { mint, owner, raw };
}

function rawAmount(value: unknown): bigint | undefined {
  const ui = asRecord(value);
  if (!ui) return undefined;
  const amount = str(ui.amount);
  if (amount && /^\d+$/.test(amount)) return BigInt(amount);
  const uiAmount = num(ui.uiAmount);
  const decimals = num(ui.decimals) ?? 0;
  if (uiAmount === undefined || !Number.isInteger(decimals) || decimals < 0 || decimals > 12) return undefined;
  const scaled = Math.round(uiAmount * 10 ** decimals);
  if (!Number.isFinite(scaled) || scaled < 0) return undefined;
  return BigInt(scaled);
}

function atMsFrom(blockTime: unknown): number | undefined {
  if (typeof blockTime !== 'number' || !Number.isFinite(blockTime) || blockTime <= 0) return undefined;
  return blockTime > 10_000_000_000 ? blockTime : blockTime * 1000;
}

function readSignatures(result: unknown): string[] {
  if (!Array.isArray(result)) throw new Error('rpc getSignaturesForAddress returned an unfamiliar result');
  const out: string[] = [];
  for (const row of result) {
    const signature = str(asRecord(row)?.signature);
    if (signature) out.push(signature);
  }
  return out;
}
