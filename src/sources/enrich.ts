import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { HttpClient } from '../net/http.js';
import type { SecuritySnapshot, TokenCandidate } from '../types.js';
import { looksLikeAddress, round } from '../util.js';
import { earlySlotBundle } from './bundle.js';
import { fetchDexScreenerToken } from './index.js';
import type { RpcPool } from './rpcPool.js';
import type { HolderFacts, MintAccountFacts } from './rpc.js';

export interface Enricher {
  enrich(candidate: TokenCandidate, now: number): Promise<SecuritySnapshot>;
}

export interface HolderMemory {
  get(mint: string): { holderCount: number; at: number } | undefined;
  set(mint: string, holderCount: number, at: number): void;
}

export function mergeSnapshot(input: {
  candidate: TokenCandidate;
  now: number;
  mode: 'paper' | 'live';
  bundleMode: AppConfig['filters']['bundleMode'];
  smartWallets: readonly string[];
  market?: TokenCandidate | undefined;
  mint?: MintAccountFacts | undefined;
  holders?: HolderFacts | undefined;
  lp?: { burnedOrLocked: boolean; evidence: string } | undefined;
  previousHolders?: { holderCount: number; at: number } | undefined;
  curve?: { progressPct: number; complete: boolean } | undefined;
}): SecuritySnapshot {
  const { candidate, market } = input;
  // Hints can only bless fixture rows, and only on paper. They never apply to a live mint.
  const hint = input.mode === 'paper' && candidate.source === 'fixture' ? candidate.hint : undefined;
  const priceUsd = market?.priceUsd ?? candidate.priceUsd ?? hint?.priceUsd;
  const liquidityUsd = market?.liquidityUsd ?? candidate.liquidityUsd ?? hint?.liquidityUsd;
  const volume5mUsd = market?.volume5mUsd ?? candidate.volume5mUsd ?? hint?.volume5mUsd;
  const volume24hUsd = market?.volume24hUsd ?? candidate.volume24hUsd ?? hint?.volume24hUsd;
  const buys5m = market?.buys5m ?? candidate.buys5m ?? hint?.buys5m;
  const sells5m = market?.sells5m ?? candidate.sells5m ?? hint?.sells5m;
  const uniqueBuyers5m = market?.uniqueBuyers5m ?? candidate.uniqueBuyers5m ?? hint?.uniqueBuyers5m;
  const priceChange5mPct = market?.priceChange5mPct ?? candidate.priceChange5mPct ?? hint?.priceChange5mPct;
  const createdAtMs = market?.createdAtMs ?? candidate.createdAtMs ?? (hint?.ageSec !== undefined ? input.now - hint.ageSec * 1000 : undefined);
  const ageSec = createdAtMs !== undefined ? Math.max(0, Math.round((input.now - createdAtMs) / 1000)) : hint?.ageSec;

  const mintAuthority = input.mint?.mintAuthority ?? hint?.mintAuthority;
  const freezeAuthority = input.mint?.freezeAuthority ?? hint?.freezeAuthority;
  const supplyRaw = input.mint?.supplyRaw ?? hint?.supplyRaw;
  const decimals = input.mint?.decimals ?? hint?.decimals;

  const top10HolderPct = input.holders?.top10HolderPct ?? hint?.top10HolderPct;
  const largestHolderPct = input.holders?.largestHolderPct ?? hint?.largestHolderPct;
  const owners = input.holders?.topHolderOwners ?? hint?.topHolderOwners;

  let bundlePct = candidate.bundlePct ?? hint?.bundlePct;
  let bundleEvidence = candidate.bundleEvidence ?? hint?.bundleEvidence;
  if (input.bundleMode === 'proxy-largest-holder' && largestHolderPct !== undefined) {
    if (bundlePct === undefined || largestHolderPct > bundlePct) {
      bundlePct = largestHolderPct;
      bundleEvidence =
        'proxy: largest single holder percent. This over-rejects whales and can miss many small bundled wallets.';
    }
  }

  let lpBurnedOrLocked = candidate.lpBurnedOrLocked ?? hint?.lpBurnedOrLocked;
  let lpEvidence = candidate.lpEvidence ?? hint?.lpEvidence;
  if (input.lp) {
    lpBurnedOrLocked = input.lp.burnedOrLocked;
    lpEvidence = input.lp.evidence;
  }

  const bondingComplete = input.curve?.complete ?? candidate.bondingComplete ?? hint?.bondingComplete;
  const bondingProgressPct = input.curve?.progressPct ?? candidate.bondingProgressPct ?? hint?.bondingProgressPct;

  const smartMoneyHits =
    owners === undefined
      ? hint?.smartMoneyHits
      : owners.filter((owner) => input.smartWallets.includes(owner)).length;

  return {
    mintValid: looksLikeAddress(candidate.mint) && (hint?.mintValid ?? true),
    mintAuthority,
    freezeAuthority,
    supplyRaw,
    decimals,
    liquidityUsd,
    volume5mUsd,
    volume24hUsd,
    top10HolderPct,
    largestHolderPct,
    bundlePct,
    bundleEvidence,
    lpBurnedOrLocked,
    lpEvidence,
    uniqueBuyers5m,
    buys5m,
    sells5m,
    priceUsd,
    priceChange5mPct,
    ageSec,
    holderCount: candidate.holderCount ?? hint?.holderCount ?? input.holders?.holderSample ?? input.previousHolders?.holderCount,
    smartMoneyHits,
    topHolderOwners: owners,
    bondingProgressPct,
    bondingComplete,
    socialNote: candidate.socialNote,
  };
}

export class OnChainEnricher implements Enricher {
  constructor(
    private readonly config: AppConfig,
    private readonly mode: 'paper' | 'live',
    private readonly http: HttpClient,
    private readonly rpc: RpcPool | undefined,
    private readonly holders: HolderMemory,
  ) {}

  async enrich(candidate: TokenCandidate, now: number): Promise<SecuritySnapshot> {
    if (this.mode === 'paper' && candidate.source === 'fixture' && candidate.hint) {
      const snapshot = mergeSnapshot({
        candidate,
        now,
        mode: this.mode,
        bundleMode: this.config.filters.bundleMode,
        smartWallets: this.config.risk.smartMoneyWallets,
        previousHolders: this.holders.get(candidate.mint),
      });
      if (snapshot.holderCount !== undefined) this.holders.set(candidate.mint, snapshot.holderCount, now);
      return snapshot;
    }

    let market: TokenCandidate | undefined;
    try {
      market = await fetchDexScreenerToken(this.http, this.config.endpoints.dexscreener, candidate.mint);
    } catch {
      market = undefined;
    }

    let mint: MintAccountFacts | undefined;
    let holderFacts: HolderFacts | undefined;
    let lp: { burnedOrLocked: boolean; evidence: string } | undefined;
    let curve: { progressPct: number; complete: boolean } | undefined;
    let slots: number[] | undefined;
    if (this.rpc) {
      try {
        mint = await this.rpc.mintFacts(candidate.mint);
      } catch {
        mint = undefined;
      }
      try {
        holderFacts = await this.rpc.holderFacts(candidate.mint, mint?.supplyRaw);
      } catch {
        holderFacts = undefined;
      }
      const lpMint = candidate.lpMint ?? market?.lpMint;
      try {
        lp = await this.rpc.lpStatus(lpMint, this.config.filters.trustedLockerOwners);
      } catch {
        lp = undefined;
      }
      if (candidate.source === 'pumpfun') {
        try {
          curve = await this.rpc.bondingCurve(candidate.mint);
        } catch {
          curve = undefined;
        }
      }
      try {
        slots = await this.rpc.recentSlots(candidate.mint);
      } catch {
        slots = undefined;
      }
    }

    const snapshot = mergeSnapshot({
      candidate,
      now,
      mode: this.mode,
      bundleMode: this.config.filters.bundleMode,
      smartWallets: this.config.risk.smartMoneyWallets,
      market,
      mint,
      holders: holderFacts,
      lp,
      curve,
      previousHolders: this.holders.get(candidate.mint),
    });
    const cluster = earlySlotBundle(slots ?? [], snapshot.ageSec);
    if (cluster && (snapshot.bundlePct === undefined || cluster.pct > snapshot.bundlePct)) {
      snapshot.bundlePct = round(cluster.pct, 2);
      snapshot.bundleEvidence = `same-slot early flow: ${cluster.count} of ${cluster.total} signatures in slot ${cluster.slot}. This is not a full bundle proof.`;
    }
    if (snapshot.holderCount !== undefined) this.holders.set(candidate.mint, snapshot.holderCount, now);
    return snapshot;
  }
}

export async function loadHolderBook(file: string): Promise<MemoryHolderBook> {
  try {
    const text = await readFile(file, 'utf8');
    const parsed = JSON.parse(text) as Record<string, { holderCount: number; at: number }>;
    return new MemoryHolderBook(parsed);
  } catch {
    // Holder history is not the account book. A bad file starts empty rather than blocking exits.
    return new MemoryHolderBook();
  }
}

export async function saveHolderBook(file: string, book: MemoryHolderBook): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(book.toJSON(), null, 2));
}

export class MemoryHolderBook implements HolderMemory {
  private readonly rows = new Map<string, { holderCount: number; at: number }>();

  constructor(initial?: Record<string, { holderCount: number; at: number }>) {
    if (!initial) return;
    for (const [mint, row] of Object.entries(initial)) this.rows.set(mint, row);
  }

  get(mint: string): { holderCount: number; at: number } | undefined {
    return this.rows.get(mint);
  }

  set(mint: string, holderCount: number, at: number): void {
    this.rows.set(mint, { holderCount, at });
  }

  toJSON(): Record<string, { holderCount: number; at: number }> {
    return Object.fromEntries(this.rows);
  }
}
