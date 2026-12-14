import { WSOL_MINT, type TokenCandidate } from '../types.js';
import { asRecord, clamp, looksLikeAddress, num, str } from '../util.js';

/** Real tokens the curve can still sell on a fresh Pump.fun coin. From the program global account. */
export const PUMP_INITIAL_REAL_TOKEN_RESERVES = 793_100_000_000_000;

export function bondingProgressPct(realTokenReserves: number | undefined, complete: boolean | undefined): number | undefined {
  if (complete === true) return 100;
  if (realTokenReserves === undefined || !Number.isFinite(realTokenReserves)) return undefined;
  if (realTokenReserves <= 0) return 100;
  const raw = (1 - realTokenReserves / PUMP_INITIAL_REAL_TOKEN_RESERVES) * 100;
  return clamp(raw, 0, 100);
}

function pairList(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const record = asRecord(body);
  if (!record) return [];
  if (Array.isArray(record.pairs)) return record.pairs;
  if (Array.isArray(record.data)) return record.data;
  return [];
}

export function parseDexScreenerPairs(body: unknown, sourceMint?: string): TokenCandidate[] {
  const out: TokenCandidate[] = [];
  for (const item of pairList(body)) {
    const pair = asRecord(item);
    if (!pair || pair.chainId !== 'solana') continue;
    const base = asRecord(pair.baseToken);
    const quote = asRecord(pair.quoteToken);
    const baseMint = str(base?.address);
    const quoteMint = str(quote?.address);
    const mint =
      sourceMint ?? (quoteMint === WSOL_MINT ? baseMint : baseMint === WSOL_MINT ? quoteMint : baseMint);
    if (!looksLikeAddress(mint)) continue;
    const volume = asRecord(pair.volume);
    const txns = asRecord(asRecord(pair.txns)?.m5);
    const liquidity = asRecord(pair.liquidity);
    const priceChange = asRecord(pair.priceChange);
    const token = mint === quoteMint ? quote : base;
    out.push({
      mint,
      symbol: str(token?.symbol) ?? 'UNKNOWN',
      name: str(token?.name) ?? 'Unknown',
      source: 'dexscreener',
      pairAddress: str(pair.pairAddress),
      dex: str(pair.dexId),
      priceUsd: num(pair.priceUsd),
      liquidityUsd: num(liquidity?.usd),
      volume5mUsd: num(volume?.m5),
      volume24hUsd: num(volume?.h24),
      buys5m: num(txns?.buys),
      sells5m: num(txns?.sells),
      priceChange5mPct: num(priceChange?.m5),
      createdAtMs: num(pair.pairCreatedAt),
    });
  }
  return out;
}

export function parseDexScreenerProfiles(body: unknown): string[] {
  const list = Array.isArray(body) ? body : (asRecord(body)?.data as unknown[] | undefined) ?? [];
  if (!Array.isArray(list)) return [];
  const mints: string[] = [];
  for (const item of list) {
    const record = asRecord(item);
    if (!record || record.chainId !== 'solana') continue;
    const mint = str(record.tokenAddress);
    if (looksLikeAddress(mint)) mints.push(mint);
  }
  return mints;
}

export function parseGeckoPools(body: unknown): TokenCandidate[] {
  const record = asRecord(body);
  const list = Array.isArray(record?.data) ? record.data : [];
  const out: TokenCandidate[] = [];
  for (const item of list) {
    const pool = asRecord(item);
    const attributes = asRecord(pool?.attributes);
    const relationships = asRecord(pool?.relationships);
    const base = asRecord(asRecord(relationships?.base_token)?.data);
    const baseId = str(base?.id);
    const mint = baseId?.startsWith('solana_') ? baseId.slice('solana_'.length) : undefined;
    if (!looksLikeAddress(mint) || !attributes) continue;
    const name = str(attributes.name) ?? 'Unknown';
    const volume = asRecord(attributes.volume_usd);
    const created = str(attributes.pool_created_at);
    const createdAtMs = created ? Date.parse(created) : undefined;
    out.push({
      mint,
      symbol: name.split('/')[0]?.trim() || 'UNKNOWN',
      name,
      source: 'geckoterminal',
      pairAddress: str(attributes.address),
      dex: 'geckoterminal',
      priceUsd: num(attributes.base_token_price_usd),
      liquidityUsd: num(attributes.reserve_in_usd),
      volume5mUsd: num(volume?.m5),
      volume24hUsd: num(volume?.h24),
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : undefined,
    });
  }
  return out;
}

export function parsePumpCoins(body: unknown): TokenCandidate[] {
  const record = asRecord(body);
  const list = Array.isArray(body) ? body : Array.isArray(record?.coins) ? record.coins : [];
  const out: TokenCandidate[] = [];
  for (const item of list) {
    const coin = asRecord(item);
    const mint = str(coin?.mint);
    if (!coin || !looksLikeAddress(mint)) continue;
    const createdSec = num(coin.created_timestamp);
    const complete = coin.complete === true ? true : coin.complete === false ? false : undefined;
    const progress = bondingProgressPct(num(coin.real_token_reserves), complete);
    const twitter = str(coin.twitter);
    out.push({
      mint,
      symbol: str(coin.symbol) ?? 'UNKNOWN',
      name: str(coin.name) ?? 'Unknown',
      source: 'pumpfun',
      priceUsd: num(coin.price_usd),
      liquidityUsd: num(coin.real_sol_reserves) === undefined ? num(coin.liquidity_usd) : undefined,
      createdAtMs: createdSec !== undefined ? (createdSec > 10_000_000_000 ? createdSec : createdSec * 1000) : undefined,
      bondingProgressPct: progress,
      bondingComplete: complete,
      socialNote: twitter,
      devWallet: address(coin.creator),
      // Bonding-curve reserves and `complete` are not evidence that LP was burned or locked.
    });
  }
  return out;
}

/**
 * Jupiter Token API v2 `/tokens/v2/recent` rows whose launchpad is pump.fun.
 * The public Pump.fun `/coins` list has been removed; this is the discovery fallback.
 * Audit flags in the payload are not copied onto the security snapshot.
 */
export function parseJupiterPumpTokens(body: unknown): TokenCandidate[] {
  const list = Array.isArray(body) ? body : [];
  const out: TokenCandidate[] = [];
  for (const item of list) {
    const token = asRecord(item);
    const mint = str(token?.id);
    if (!token || token.launchpad !== 'pump.fun' || !looksLikeAddress(mint)) continue;
    const stats5 = asRecord(token.stats5m);
    const stats24 = asRecord(token.stats24h);
    const created = str(token.createdAt);
    const createdAtMs = created ? Date.parse(created) : undefined;
    out.push({
      mint,
      symbol: str(token.symbol) ?? 'UNKNOWN',
      name: str(token.name) ?? 'Unknown',
      source: 'pumpfun',
      priceUsd: num(token.usdPrice),
      liquidityUsd: num(token.liquidity),
      volume5mUsd: volumeUsd(stats5),
      volume24hUsd: volumeUsd(stats24),
      buys5m: num(stats5?.numBuys),
      sells5m: num(stats5?.numSells),
      uniqueBuyers5m: num(stats5?.numTraders),
      priceChange5mPct: num(stats5?.priceChange),
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : undefined,
      holderCount: num(token.holderCount),
      socialNote: str(token.twitter),
      devWallet: address(token.dev) ?? address(token.creator),
    });
  }
  return out;
}

function address(value: unknown): string | undefined {
  const text = str(value);
  return looksLikeAddress(text) ? text : undefined;
}

function volumeUsd(stats: Record<string, unknown> | undefined): number | undefined {
  if (!stats) return undefined;
  const buy = num(stats.buyVolume);
  const sell = num(stats.sellVolume);
  if (buy === undefined && sell === undefined) return undefined;
  return (buy ?? 0) + (sell ?? 0);
}

export function parseRaydiumPools(body: unknown): TokenCandidate[] {
  const root = asRecord(body);
  const data = asRecord(root?.data);
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(root?.data) ? root.data : [];
  const out: TokenCandidate[] = [];
  for (const item of list) {
    const pool = asRecord(item);
    if (!pool) continue;
    const mintA = asRecord(pool.mintA);
    const mintB = asRecord(pool.mintB);
    const addressA = str(mintA?.address);
    const addressB = str(mintB?.address);
    const tokenMint = addressB === WSOL_MINT ? addressA : addressA === WSOL_MINT ? addressB : addressA;
    const tokenMeta = tokenMint === addressA ? mintA : mintB;
    if (!looksLikeAddress(tokenMint)) continue;
    const burnPercent = num(pool.burnPercent);
    const burned = burnPercent !== undefined && burnPercent >= 95;
    out.push({
      mint: tokenMint,
      symbol: str(tokenMeta?.symbol) ?? 'UNKNOWN',
      name: str(tokenMeta?.symbol) ?? 'Unknown',
      source: 'raydium',
      pairAddress: str(pool.id),
      dex: 'raydium',
      priceUsd: num(pool.price),
      liquidityUsd: num(pool.tvl),
      volume24hUsd: num(asRecord(pool.day)?.volume) ?? num(pool.volume24h),
      lpMint: str(pool.lpMint),
      lpBurnedOrLocked: burned ? true : undefined,
      lpEvidence: burned ? `raydium burnPercent ${burnPercent}` : undefined,
    });
  }
  return out;
}
