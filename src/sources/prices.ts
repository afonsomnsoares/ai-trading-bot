import type { JsonClient } from '../net/http.js';
import { WSOL_MINT } from '../types.js';
import { asRecord, num } from '../util.js';
import { fetchDexScreenerToken } from './index.js';

interface CachedPrice {
  price: number;
  at: number;
}

/**
 * Marks expire. An open position is priced again once `maxAgeMs` has passed,
 * whether or not scout listed that mint on the current tick.
 * DexScreener is tried first. Jupiter price v3 covers a miss. GeckoTerminal simple price is next, then its token endpoint.
 */
export class PriceBook {
  private readonly cache = new Map<string, CachedPrice>();

  constructor(
    private readonly http: JsonClient,
    private readonly dexBase: string,
    private readonly jupiterPriceBase: string,
    private readonly geckoBase?: string,
  ) {}

  remember(mint: string, priceUsd: number | undefined, at = Date.now()): void {
    if (priceUsd !== undefined && priceUsd > 0) this.cache.set(mint, { price: priceUsd, at });
  }

  async mark(mint: string, maxAgeMs: number, at = Date.now()): Promise<number | undefined> {
    const cached = this.cache.get(mint);
    if (cached && at - cached.at <= maxAgeMs) return cached.price;
    const fresh = await this.fetch(mint);
    if (fresh !== undefined) {
      this.cache.set(mint, { price: fresh, at });
      return fresh;
    }
    return undefined;
  }

  async solPrice(fallbackUsd: number, maxAgeMs: number, at = Date.now()): Promise<{ usd: number; stale: boolean }> {
    const marked = await this.mark(WSOL_MINT, maxAgeMs, at);
    if (marked !== undefined) return { usd: marked, stale: false };
    return { usd: fallbackUsd, stale: true };
  }

  private async fetch(mint: string): Promise<number | undefined> {
    try {
      const row = await fetchDexScreenerToken(this.http, this.dexBase, mint);
      if (row?.priceUsd !== undefined && row.priceUsd > 0) return row.priceUsd;
    } catch {
      // Jupiter is the fallback when DexScreener misses or rate-limits.
    }
    try {
      const body = await this.http.getJson(`${this.jupiterPriceBase.replace(/\/$/, '')}?ids=${encodeURIComponent(mint)}`);
      const price = jupiterUsdPrice(body, mint);
      if (price !== undefined && price > 0) return price;
    } catch {
      // GeckoTerminal is the next fallback when Jupiter misses.
    }
    if (!this.geckoBase) return undefined;
    const geckoBase = this.geckoBase.replace(/\/$/, '');
    try {
      const body = await this.http.getJson(
        `${geckoBase}/simple/networks/solana/token_price/${encodeURIComponent(mint)}`,
      );
      const price = geckoUsdPrice(body, mint);
      if (price !== undefined && price > 0) return price;
    } catch {
      // The public token endpoint is the last try when the simple price call misses.
    }
    try {
      const body = await this.http.getJson(`${geckoBase}/networks/solana/tokens/${encodeURIComponent(mint)}`);
      const price = geckoTokenUsdPrice(body);
      if (price !== undefined && price > 0) return price;
    } catch {
      return undefined;
    }
    return undefined;
  }
}

export function jupiterUsdPrice(body: unknown, mint: string): number | undefined {
  const row = asRecord(asRecord(body)?.[mint]);
  return num(row?.usdPrice);
}

export function geckoUsdPrice(body: unknown, mint: string): number | undefined {
  const prices = asRecord(asRecord(asRecord(body)?.data)?.attributes)?.token_prices;
  return num(asRecord(prices)?.[mint]);
}

export function geckoTokenUsdPrice(body: unknown): number | undefined {
  return num(asRecord(asRecord(asRecord(body)?.data)?.attributes)?.price_usd);
}
