import { HttpError, type JsonClient } from '../net/http.js';
import type { AppConfig } from '../config.js';
import { fixtureCandidates } from './fixture.js';
import { parseDexScreenerPairs, parseDexScreenerProfiles, parseGeckoPools, parseJupiterPumpTokens, parsePumpCoins, parseRaydiumPools } from './parse.js';
import type { SourceId, TokenCandidate } from '../types.js';
import { errorMessage } from '../util.js';

export interface MarketSource {
  id: SourceId;
  discover(limit: number): Promise<TokenCandidate[]>;
}

export function dedupeCandidates(candidates: TokenCandidate[], limit: number): TokenCandidate[] {
  const seen = new Set<string>();
  const out: TokenCandidate[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.mint)) continue;
    seen.add(candidate.mint);
    out.push(candidate);
    if (out.length >= limit) break;
  }
  return out;
}

export function buildSources(config: AppConfig, http: JsonClient, now: () => number): MarketSource[] {
  const sources: MarketSource[] = [];
  if (config.sources.dexscreener) sources.push(new DexScreenerSource(http, config.endpoints.dexscreener));
  if (config.sources.pumpfun) {
    sources.push(new PumpFunSource(http, config.endpoints.pumpfun, config.endpoints.jupiterTokens));
  }
  if (config.sources.raydium) sources.push(new RaydiumSource(http, config.endpoints.raydium));
  if (config.sources.geckoterminal) sources.push(new GeckoSource(http, config.endpoints.geckoterminal));
  if (config.sources.fixture) {
    sources.push({
      id: 'fixture',
      async discover(limit: number) {
        return fixtureCandidates(now()).slice(0, limit);
      },
    });
  }
  return sources;
}

export class DexScreenerSource implements MarketSource {
  id = 'dexscreener' as const;

  constructor(
    private readonly http: JsonClient,
    private readonly base: string,
  ) {}

  async discover(limit: number): Promise<TokenCandidate[]> {
    const profiles = await this.http.getJson(`${this.base}/token-profiles/latest/v1`);
    const mints = parseDexScreenerProfiles(profiles).slice(0, Math.min(limit, 30));
    if (mints.length === 0) return [];
    const pairs = await this.http.getJson(`${this.base}/tokens/v1/solana/${mints.join(',')}`);
    return dedupeCandidates(parseDexScreenerPairs(pairs), limit);
  }
}

export class PumpFunSource implements MarketSource {
  id = 'pumpfun' as const;

  constructor(
    private readonly http: JsonClient,
    private readonly url: string,
    private readonly jupiterTokensUrl: string,
  ) {}

  async discover(limit: number): Promise<TokenCandidate[]> {
    try {
      const body = await this.http.getJson(this.url);
      const coins = parsePumpCoins(body).slice(0, limit);
      if (coins.length > 0) return coins;
    } catch (error) {
      if (!shouldFallback(error)) throw error;
    }
    const recent = await this.http.getJson(this.jupiterTokensUrl);
    return parseJupiterPumpTokens(recent).slice(0, limit);
  }
}

function shouldFallback(error: unknown): boolean {
  if (error instanceof HttpError) return error.status === 404 || error.status === 403 || error.status === 429 || error.status >= 500;
  const message = error instanceof Error ? error.message : '';
  return /timeout|aborted|fetch failed|ECONN/i.test(message);
}

export class RaydiumSource implements MarketSource {
  id = 'raydium' as const;

  constructor(
    private readonly http: JsonClient,
    private readonly url: string,
  ) {}

  async discover(limit: number): Promise<TokenCandidate[]> {
    const body = await this.http.getJson(this.url);
    return parseRaydiumPools(body).slice(0, limit);
  }
}

export class GeckoSource implements MarketSource {
  id = 'geckoterminal' as const;

  constructor(
    private readonly http: JsonClient,
    private readonly url: string,
  ) {}

  async discover(limit: number): Promise<TokenCandidate[]> {
    const body = await this.http.getJson(this.url);
    return parseGeckoPools(body).slice(0, limit);
  }
}

export async function discoverAll(
  sources: MarketSource[],
  limit: number,
): Promise<{ candidates: TokenCandidate[]; errors: Array<{ source: SourceId; message: string }> }> {
  const errors: Array<{ source: SourceId; message: string }> = [];
  const batches = await Promise.all(
    sources.map(async (source) => {
      try {
        return await source.discover(limit);
      } catch (error) {
        errors.push({ source: source.id, message: errorMessage(error) });
        return [];
      }
    }),
  );
  return { candidates: dedupeCandidates(batches.flat(), limit), errors };
}

export async function fetchDexScreenerToken(http: JsonClient, base: string, mint: string): Promise<TokenCandidate | undefined> {
  const body = await http.getJson(`${base}/latest/dex/tokens/${mint}`);
  const pairs = parseDexScreenerPairs(body, mint);
  pairs.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
  return pairs[0];
}
