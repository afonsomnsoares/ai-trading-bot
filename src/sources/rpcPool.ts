import { Connection, PublicKey, type ConnectionConfig } from '@solana/web3.js';
import { interpretSignatureStatus } from '../execution/confirm.js';
import { sleep } from '../util.js';
import type { FlowPoint } from './bundle.js';
import {
  bondingCurvePda,
  loadDevTokenBalance,
  loadHolders,
  loadMint,
  lpLooksBurnedOrLocked,
  parseBondingCurve,
  type BondingCurveFacts,
  type HolderFacts,
  type MintAccountFacts,
} from './rpc.js';

export function scrubUrl(message: string): string {
  return message.replace(/https?:\/\/[^\s]+/g, (url) => {
    try {
      return new URL(url).origin;
    } catch {
      return '[url]';
    }
  });
}

export function isRetryableRpcError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|rate limit|too many requests|timeout|timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|503|502|504|fetch failed|socket hang up|aborted/i.test(
    message,
  );
}

/** A dropped response after the node may have accepted a transaction is not safe to send again. */
export function isSafeToRetrySend(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|aborted/i.test(message)) return false;
  return /429|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(message);
}

interface CacheEntry<T> {
  at: number;
  ttlMs: number;
  value: T;
}

export class TtlCache<T> {
  private readonly rows = new Map<string, CacheEntry<T>>();

  constructor(private readonly ttlMs: number, private readonly now: () => number) {}

  get(key: string): T | undefined {
    const row = this.rows.get(key);
    if (!row) return undefined;
    if (this.now() - row.at > row.ttlMs) {
      this.rows.delete(key);
      return undefined;
    }
    return row.value;
  }

  set(key: string, value: T, ttlMs = this.ttlMs): void {
    this.rows.set(key, { at: this.now(), ttlMs, value });
  }
}

export class RpcPool {
  private readonly connections: Connection[];
  readonly mintCache: TtlCache<MintAccountFacts>;
  readonly lpCache: TtlCache<{ value: { burnedOrLocked: boolean; evidence: string } | undefined }>;
  readonly holderCache: TtlCache<HolderFacts>;
  readonly curveCache: TtlCache<{ value: BondingCurveFacts | undefined }>;
  readonly slotCache: TtlCache<number[]>;
  readonly flowCache: TtlCache<FlowPoint[]>;
  lastError: string | undefined;
  private readonly unknownTtlMs: number;

  constructor(
    urls: string[],
    options: {
      timeoutMs: number;
      mintTtlMs: number;
      lpTtlMs: number;
      unknownTtlMs?: number;
      now?: () => number;
    },
  ) {
    const unique = [...new Set(urls.map((url) => url.trim()).filter((url) => url.length > 0))];
    if (unique.length === 0) throw new Error('at least one Solana RPC URL is required');
    const config: ConnectionConfig = {
      commitment: 'confirmed',
      disableRetryOnRateLimit: true,
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(options.timeoutMs) }),
    };
    this.connections = unique.map((url) => new Connection(url, config));
    const now = options.now ?? (() => Date.now());
    this.unknownTtlMs = options.unknownTtlMs ?? 30_000;
    this.mintCache = new TtlCache(options.mintTtlMs, now);
    this.lpCache = new TtlCache(options.lpTtlMs, now);
    this.holderCache = new TtlCache(60_000, now);
    this.curveCache = new TtlCache(60_000, now);
    this.slotCache = new TtlCache(120_000, now);
    this.flowCache = new TtlCache(60_000, now);
  }

  get urlCount(): number {
    return this.connections.length;
  }

  async mintFacts(mint: string): Promise<MintAccountFacts> {
    const hit = this.mintCache.get(mint);
    if (hit) return hit;
    const value = await loadMint(this.reader(), mint);
    const unknown = value.mintAuthority === undefined || value.freezeAuthority === undefined;
    this.mintCache.set(mint, value, unknown ? this.unknownTtlMs : undefined);
    return value;
  }

  async holderFacts(mint: string, supplyRaw: string | undefined): Promise<HolderFacts> {
    const key = `${mint}:${supplyRaw ?? ''}`;
    const hit = this.holderCache.get(key);
    if (hit) return hit;
    const value = await loadHolders(this.reader(), mint, supplyRaw);
    this.holderCache.set(key, value);
    return value;
  }

  async lpStatus(
    lpMint: string | undefined,
    trustedLockers: readonly string[],
  ): Promise<{ burnedOrLocked: boolean; evidence: string } | undefined> {
    if (!lpMint) return undefined;
    const hit = this.lpCache.get(lpMint);
    if (hit) return hit.value;
    const value = await lpLooksBurnedOrLocked(this.reader(), lpMint, trustedLockers);
    this.lpCache.set(lpMint, { value }, value === undefined ? this.unknownTtlMs : undefined);
    return value;
  }

  async bondingCurve(mint: string): Promise<BondingCurveFacts | undefined> {
    const hit = this.curveCache.get(mint);
    if (hit) return hit.value;
    const pda = bondingCurvePda(mint);
    if (!pda) return undefined;
    const account = await this.attempt((connection) => connection.getAccountInfo(pda));
    const value = parseBondingCurve(account?.data);
    this.curveCache.set(mint, { value });
    return value;
  }

  /** Raw balance of this mint in the dev wallet. Undefined when the balance cannot be proven. */
  async devTokenBalanceRaw(owner: string, mint: string): Promise<string | undefined> {
    return loadDevTokenBalance(this.reader(), owner, mint);
  }

  async recentSlots(mint: string): Promise<number[]> {
    const hit = this.slotCache.get(mint);
    if (hit) return hit;
    const signatures = await this.attempt((connection) =>
      connection.getSignaturesForAddress(new PublicKey(mint), { limit: 25 }),
    );
    const slots = signatures.map((row) => row.slot);
    this.slotCache.set(mint, slots);
    return slots;
  }

  /**
   * Slot list, plus fee payers for coins younger than 60 minutes.
   * The parsed fetch is one getParsedTransactions of at most 12 signatures.
   * Older coins skip that call. A parse failure still returns the slots.
   */
  async recentFlow(
    mint: string,
    ageSec: number | undefined,
    limits?: { sample?: number; parse?: number },
  ): Promise<FlowPoint[]> {
    const sampleLimit = clampLimit(limits?.sample, 25, 40);
    const parseLimit = clampLimit(limits?.parse, 12, 24);
    const hit = this.flowCache.get(mint);
    if (hit) return hit;
    const signatures = await this.attempt((connection) =>
      connection.getSignaturesForAddress(new PublicKey(mint), { limit: sampleLimit }),
    );
    const slots = signatures.map((row) => row.slot);
    this.slotCache.set(mint, slots);
    if (ageSec === undefined || ageSec > 3_600 || parseLimit === 0) {
      const points = slots.map((slot) => ({ slot }));
      this.flowCache.set(mint, points);
      return points;
    }
    const sample = signatures.slice(0, parseLimit);
    let points: FlowPoint[] = sample.map((row) => ({ slot: row.slot }));
    try {
      const parsed = await this.attempt((connection) =>
        connection.getParsedTransactions(
          sample.map((row) => row.signature),
          { maxSupportedTransactionVersion: 0 },
        ),
      );
      points = sample.map((row, index) => ({ slot: row.slot, signer: signerOf(parsed[index] ?? null) }));
    } catch {
      points = sample.map((row) => ({ slot: row.slot }));
    }
    this.flowCache.set(mint, points);
    return points;
  }

  /**
   * At most `limit` extra wallets. Each one costs a signature list and one parsed transaction.
   * A miss leaves fundedBy unset.
   */
  async attachFunding(points: FlowPoint[], limit: number): Promise<FlowPoint[]> {
    const budget = Math.max(0, Math.min(8, limit));
    if (budget === 0) return points;
    const next = points.map((point) => ({ ...point }));
    const seen = new Set<string>();
    let used = 0;
    for (const point of next) {
      if (!point.signer || seen.has(point.signer) || used >= budget) continue;
      seen.add(point.signer);
      used += 1;
      try {
        const signatures = await this.attempt((connection) =>
          connection.getSignaturesForAddress(new PublicKey(point.signer ?? ''), { limit: 1 }),
        );
        const signature = signatures[0]?.signature;
        if (!signature) continue;
        const parsed = await this.attempt((connection) =>
          connection.getParsedTransactions([signature], { maxSupportedTransactionVersion: 0 }),
        );
        const source = fundingSource(parsed[0] ?? null);
        if (source && source !== point.signer) point.fundedBy = source;
      } catch {
        // This wallet stays unlinked. The rest of the sample still counts.
      }
    }
    return next;
  }

  async getBalance(owner: PublicKey): Promise<number> {
    return this.attempt((connection) => connection.getBalance(owner));
  }

  /**
   * Raw token amount owned by `owner` for `mint`, across SPL Token and Token-2022.
   * Any RPC or parse failure returns undefined so the caller can keep the quote.
   */
  async tokenBalance(owner: PublicKey, mint: string): Promise<string | undefined> {
    let mintKey: PublicKey;
    try {
      mintKey = new PublicKey(mint);
    } catch {
      return undefined;
    }
    const mintText = mintKey.toBase58();
    const filters: ({ mint: PublicKey } | { programId: PublicKey })[] = [
      { mint: mintKey },
      { programId: new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb') },
    ];
    for (const filter of filters) {
      try {
        const response = await this.attempt((connection) => connection.getParsedTokenAccountsByOwner(owner, filter));
        const total = sumTokenAmounts(response.value, mintText);
        if (total !== undefined) return total;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async sendRawTransaction(raw: Uint8Array): Promise<string> {
    let last: unknown;
    for (let index = 0; index < this.connections.length; index += 1) {
      const connection = this.connections[index];
      if (!connection) continue;
      try {
        return await connection.sendRawTransaction(Buffer.from(raw), { skipPreflight: false });
      } catch (error) {
        last = error;
        this.lastError = scrubUrl(error instanceof Error ? error.message : 'rpc send failed');
        if (!isSafeToRetrySend(error)) throw error;
      }
    }
    throw last instanceof Error ? last : new Error('rpc send failed');
  }

  async signatureState(signature: string): Promise<'confirmed' | 'failed' | 'pending'> {
    const result = await this.attempt((connection) =>
      connection.getSignatureStatuses([signature], { searchTransactionHistory: true }),
    );
    return interpretSignatureStatus(result.value[0] ?? null);
  }

  private reader(): Connection {
    const connection = this.connections[0];
    if (!connection) throw new Error('no rpc configured');
    return this.asRetrying(connection);
  }

  /**
   * loadMint and the other helpers call methods on whatever object they are given.
   * Wrapping the primary connection lets those helpers inherit fallback and backoff.
   */
  private asRetrying(primary: Connection): Connection {
    const pool = this;
    return new Proxy(primary, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => pool.attempt((connection) => (value as (...inner: unknown[]) => Promise<unknown>).apply(connection, args));
      },
    });
  }

  private async attempt<T>(op: (connection: Connection) => Promise<T>): Promise<T> {
    let last: unknown;
    const tries = this.connections.length * 3;
    for (let index = 0; index < tries; index += 1) {
      const connection = this.connections[index % this.connections.length];
      if (!connection) continue;
      try {
        const value = await op(connection);
        this.lastError = undefined;
        return value;
      } catch (error) {
        last = error;
        this.lastError = scrubUrl(error instanceof Error ? error.message : 'rpc failed');
        if (!isRetryableRpcError(error) || index === tries - 1) break;
        await sleep(Math.min(2_000, 200 * 2 ** Math.min(index, 4)));
      }
    }
    throw last instanceof Error ? last : new Error('rpc failed');
  }
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(max, Math.floor(value)));
}

function fundingSource(tx: { transaction?: { message?: { instructions?: readonly unknown[] } } } | null): string | undefined {
  const instructions = tx?.transaction?.message?.instructions;
  if (!instructions) return undefined;
  for (const instruction of instructions) {
    if (!instruction || typeof instruction !== 'object') continue;
    const row = instruction as { program?: string; parsed?: { type?: string; info?: { source?: string } } };
    if (row.program === 'system' && row.parsed?.type === 'transfer' && row.parsed.info?.source) {
      return row.parsed.info.source;
    }
  }
  return undefined;
}

function signerOf(tx: { transaction?: { message?: { accountKeys?: readonly unknown[] } } } | null): string | undefined {
  const keys = tx?.transaction?.message?.accountKeys;
  if (!keys) return undefined;
  for (const key of keys) {
    if (!key || typeof key !== 'object') continue;
    const row = key as { signer?: boolean; pubkey?: { toBase58?: () => string } };
    if (row.signer !== true || !row.pubkey || typeof row.pubkey.toBase58 !== 'function') continue;
    return row.pubkey.toBase58();
  }
  return undefined;
}

function sumTokenAmounts(
  rows: readonly { account: { data: { parsed?: unknown } } }[],
  mint: string,
): string | undefined {
  let total = 0n;
  let found = false;
  for (const row of rows) {
    const amount = mintAmount(row.account.data, mint);
    if (amount === undefined) continue;
    total += BigInt(amount);
    found = true;
  }
  return found ? total.toString() : undefined;
}

function mintAmount(data: { parsed?: unknown }, mint: string): string | undefined {
  const parsed = data.parsed;
  if (!parsed || typeof parsed !== 'object') return undefined;
  const info = (parsed as { info?: unknown }).info;
  if (!info || typeof info !== 'object') return undefined;
  const row = info as { mint?: unknown; tokenAmount?: { amount?: unknown } };
  if (row.mint !== mint) return undefined;
  const amount = row.tokenAmount?.amount;
  if (typeof amount !== 'string' || !/^\d+$/.test(amount)) return undefined;
  return amount;
}
