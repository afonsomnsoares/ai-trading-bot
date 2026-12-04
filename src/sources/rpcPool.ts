import { Connection, PublicKey, type ConnectionConfig } from '@solana/web3.js';
import { interpretSignatureStatus } from '../execution/confirm.js';
import { sleep } from '../util.js';
import {
  bondingCurvePda,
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
  value: T;
}

export class TtlCache<T> {
  private readonly rows = new Map<string, CacheEntry<T>>();

  constructor(private readonly ttlMs: number, private readonly now: () => number) {}

  get(key: string): T | undefined {
    const row = this.rows.get(key);
    if (!row) return undefined;
    if (this.now() - row.at > this.ttlMs) {
      this.rows.delete(key);
      return undefined;
    }
    return row.value;
  }

  set(key: string, value: T): void {
    this.rows.set(key, { at: this.now(), value });
  }
}

export class RpcPool {
  private readonly connections: Connection[];
  readonly mintCache: TtlCache<MintAccountFacts>;
  readonly lpCache: TtlCache<{ value: { burnedOrLocked: boolean; evidence: string } | undefined }>;
  readonly holderCache: TtlCache<HolderFacts>;
  readonly curveCache: TtlCache<{ value: BondingCurveFacts | undefined }>;
  readonly slotCache: TtlCache<number[]>;
  lastError: string | undefined;

  constructor(
    urls: string[],
    options: {
      timeoutMs: number;
      mintTtlMs: number;
      lpTtlMs: number;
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
    this.mintCache = new TtlCache(options.mintTtlMs, now);
    this.lpCache = new TtlCache(options.lpTtlMs, now);
    this.holderCache = new TtlCache(60_000, now);
    this.curveCache = new TtlCache(60_000, now);
    this.slotCache = new TtlCache(120_000, now);
  }

  get urlCount(): number {
    return this.connections.length;
  }

  async mintFacts(mint: string): Promise<MintAccountFacts> {
    const hit = this.mintCache.get(mint);
    if (hit) return hit;
    const value = await loadMint(this.reader(), mint);
    this.mintCache.set(mint, value);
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
    this.lpCache.set(lpMint, { value });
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

  async getBalance(owner: PublicKey): Promise<number> {
    return this.attempt((connection) => connection.getBalance(owner));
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
