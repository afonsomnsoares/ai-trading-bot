import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { jupiterQuote } from '../execution/jupiter.js';
import type { HttpClient } from '../net/http.js';
import { WSOL_MINT, type SecuritySnapshot, type TokenCandidate } from '../types.js';
import { asRecord, looksLikeAddress, round, str } from '../util.js';
import { applyFilters } from '../agents/filter.js';
import { block0SniperPct } from './block0.js';
import { correlatedBundle, earlySlotBundle, higherBundle, measuredBundle, type FlowPoint } from './bundle.js';
import { bundleRpcCost, ClusterMemory, scoreOwnershipCluster, tracesFromFlow, type OwnershipCluster } from './ownership.js';
import { devHoldPct, devSoldPct, MemoryDevBook } from './devWallet.js';
import { honeypotFromRoundTrip, honeypotRequired } from './honeypot.js';
import { fetchDexScreenerToken } from './index.js';
import type { RpcPool } from './rpcPool.js';
import type { HolderFacts, MintAccountFacts } from './rpc.js';
import { transferTaxPct } from './tokenTax.js';

/** 0.01 SOL. Quoted, never spent. A buy quote then a sell quote of whatever the buy would receive. */
const HONEYPOT_PROBE_LAMPORTS = '10000000';
const DEV_BALANCE_CACHE_MS = 60_000;

export interface Enricher {
  enrich(candidate: TokenCandidate, now: number): Promise<SecuritySnapshot>;
  devBook?: MemoryDevBook;
  clusters?: ClusterMemory;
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

  // null means the authority is revoked. ?? would turn that null into undefined when the hint is absent.
  const mintAuthority = input.mint ? input.mint.mintAuthority : hint?.mintAuthority;
  const freezeAuthority = input.mint ? input.mint.freezeAuthority : hint?.freezeAuthority;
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
    socialNote: candidate.socialNote ?? hint?.socialNote,
    socialScore: candidate.socialScore ?? hint?.socialScore,
    narrativeLabel: candidate.narrativeLabel ?? hint?.narrativeLabel,
    socialBreakdown: candidate.socialBreakdown ?? hint?.socialBreakdown,
    theme: candidate.theme ?? hint?.theme,
    clusterScore: candidate.hint?.clusterScore,
    clusterEvidence: candidate.hint?.clusterEvidence,
    clusterWalletCount: candidate.hint?.clusterWalletCount,
    clusterLink: candidate.hint?.clusterLink,
    clusterSample: candidate.hint?.clusterSample,
    devHoldPct: candidate.devHoldPct ?? hint?.devHoldPct,
    devWallet: candidate.devWallet ?? hint?.devWallet,
    devBalanceRaw: candidate.devBalanceRaw ?? hint?.devBalanceRaw,
    transferTaxPct: candidate.transferTaxPct ?? hint?.transferTaxPct,
    block0SniperPct: candidate.block0SniperPct ?? hint?.block0SniperPct,
    honeypot: candidate.honeypot ?? hint?.honeypot,
    honeypotEvidence: candidate.honeypotEvidence ?? hint?.honeypotEvidence,
    devSoldPct: candidate.devSoldPct ?? hint?.devSoldPct,
    migrationReady: candidate.migrationReady ?? hint?.migrationReady ?? (bondingComplete === true && lpBurnedOrLocked === true),
    copyTradeHits: candidate.copyTradeHits ?? hint?.copyTradeHits,
    tag: candidate.source,
  };
}

/**
 * A same-slot or nearby-slot cluster can raise bundle percent. It cannot lower it.
 * require-source-field fills a missing source field from the same sample when the raise rule did not fire.
 */
export function applyClusterBundle(
  snapshot: SecuritySnapshot,
  flow: readonly FlowPoint[],
  mode: AppConfig['filters']['bundleMode'],
): void {
  const sameSlot = higherBundle(snapshot.bundlePct, earlySlotBundle(flow.map((point) => point.slot), snapshot.ageSec));
  const adjacent = higherBundle(snapshot.bundlePct, correlatedBundle(flow, snapshot.ageSec));
  const cluster = adjacent && (!sameSlot || adjacent.pct > sameSlot.pct) ? adjacent : sameSlot;
  if (cluster) {
    writeBundle(snapshot, cluster, flow, false);
    return;
  }
  if (snapshot.bundlePct !== undefined || mode !== 'require-source-field') return;
  const measured = measuredBundle(flow, snapshot.ageSec);
  if (!measured) return;
  writeBundle(snapshot, measured, flow, true);
}

/**
 * A suspicious ownership cluster can raise bundle percent. It cannot lower it.
 * A cached cluster can only replace this read when its score is higher and still inside the TTL.
 */
export function applyOwnershipCluster(
  snapshot: SecuritySnapshot,
  flow: readonly FlowPoint[],
  mint: string,
  now: number,
  cache: ClusterMemory | undefined,
  ttlMs: number,
): void {
  const computed = scoreOwnershipCluster(tracesFromFlow(flow), snapshot.ageSec);
  const cached = cache?.get(mint, now, ttlMs);
  const cluster = higherCluster(cached, computed);
  if (!cluster) return;
  snapshot.clusterScore = cluster.score;
  snapshot.clusterEvidence = cluster.reason;
  snapshot.clusterWalletCount = cluster.walletCount ?? cluster.wallets.length;
  snapshot.clusterLink = cluster.link;
  snapshot.clusterSample = cluster.sample;
  if (cluster.suspicious && (snapshot.bundlePct === undefined || cluster.sharePct > snapshot.bundlePct)) {
    snapshot.bundlePct = round(cluster.sharePct, 2);
    snapshot.bundleEvidence = cluster.reason;
  }
  cache?.remember(mint, cluster, now);
}

function higherCluster(cached: OwnershipCluster | undefined, computed: OwnershipCluster | undefined): OwnershipCluster | undefined {
  if (!cached) return computed;
  if (!computed) return cached;
  return cached.score > computed.score ? cached : computed;
}

/**
 * A budget of 0 is unlimited, so the default paper path still clusters.
 * A positive budget allows the next mint only when used + cost still fits.
 */
export function clusterReadAllowed(used: number, cost: number, budget: number): boolean {
  if (budget <= 0) return true;
  return used + cost <= budget;
}

function writeBundle(
  snapshot: SecuritySnapshot,
  cluster: { pct: number; slot: number; count: number; total: number },
  flow: readonly FlowPoint[],
  filled: boolean,
): void {
  snapshot.bundlePct = round(cluster.pct, 2);
  const wallets = flow.some((point) => point.signer);
  const basis = wallets
    ? `cluster wallets: ${cluster.count} distinct of ${cluster.total} around slot ${cluster.slot}. Share of the sample, not of supply.`
    : `same-slot early flow: ${cluster.count} of ${cluster.total} signatures in slot ${cluster.slot}. This is not a full bundle proof.`;
  snapshot.bundleEvidence = filled
    ? `own cluster calc because the source omitted bundle percent. ${basis}`
    : `${basis} This can only raise bundle percent.`;
}

export class OnChainEnricher implements Enricher {
  /**
   * Estimated clustering RPC calls already counted in this process.
   * filters.clusterRpcBudget is a process cap. A restart clears this counter.
   * There is no calendar-day reset. One session is the window.
   */
  private clusterRpcSpentThisProcess = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly mode: 'paper' | 'live',
    private readonly http: HttpClient,
    private readonly rpc: RpcPool | undefined,
    private readonly holders: HolderMemory,
    readonly devBook: MemoryDevBook = new MemoryDevBook(),
    readonly clusters: ClusterMemory = new ClusterMemory(),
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
      this.applyKnownDevHold(snapshot);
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
    let curve: { progressPct: number; complete: boolean; creator?: string } | undefined;
    let slots: number[] | undefined;
    let flow: FlowPoint[] | undefined;
    let clusterThisMint = false;
    const clusterCost = bundleRpcCost(
      this.config.filters.bundleSampleSize,
      this.config.filters.bundleParseSize,
      this.config.filters.bundleFundingLookups,
    );
    const clusterAllowed = clusterReadAllowed(
      this.clusterRpcSpentThisProcess,
      clusterCost,
      this.config.filters.clusterRpcBudget,
    );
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
      if (candidate.source === 'pumpfun' || candidate.source === 'pumpstream') {
        try {
          curve = await this.rpc.bondingCurve(candidate.mint);
        } catch {
          curve = undefined;
        }
      }
      if (!candidate.devWallet && curve?.creator) candidate.devWallet = curve.creator;
      try {
        const ageGuess =
          candidate.createdAtMs !== undefined ? Math.max(0, (now - candidate.createdAtMs) / 1000) : undefined;
        if (this.rpc.recentFlow) {
          flow = await this.rpc.recentFlow(candidate.mint, ageGuess, {
            sample: this.config.filters.bundleSampleSize,
            parse: this.config.filters.bundleParseSize,
          });
          // Over budget: keep the slot sample for bundle percent, and skip the extra funding lookups.
          if (flow && clusterAllowed && this.config.filters.bundleFundingLookups > 0 && this.rpc.attachFunding) {
            try {
              flow = await this.rpc.attachFunding(flow, this.config.filters.bundleFundingLookups);
            } catch {
              // The slot sample still stands. Missing funders stay unknown.
            }
          }
          slots = flow.map((point) => point.slot);
          clusterThisMint = clusterAllowed && flow.length > 0;
        } else {
          slots = await this.rpc.recentSlots(candidate.mint);
        }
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
    applyClusterBundle(snapshot, flow && flow.length > 0 ? flow : (slots ?? []).map((slot) => ({ slot })), this.config.filters.bundleMode);
    // A skipped mint leaves clusterScore unset. That is not a kill unless bundleStrict is on.
    if (clusterThisMint && flow && flow.length > 0) {
      applyOwnershipCluster(snapshot, flow, candidate.mint, now, this.clusters, this.config.filters.clusterCacheMs);
      this.noteClusterRpcSpend(clusterCost);
    }
    if (slots !== undefined) {
      const sniperPct = block0SniperPct(slots);
      if (sniperPct !== undefined) snapshot.block0SniperPct = sniperPct;
    }
    if (mint?.transferFeeBps !== undefined) {
      const taxPct = transferTaxPct(mint.transferFeeBps);
      if (taxPct !== undefined) snapshot.transferTaxPct = taxPct;
    }
    await this.readDevBalance(snapshot, candidate.mint, now);
    this.applyKnownDevHold(snapshot);
    await this.maybeProbeHoneypot(candidate, snapshot);
    if (snapshot.holderCount !== undefined) this.holders.set(candidate.mint, snapshot.holderCount, now);
    return snapshot;
  }

  /** Counts a mint this process actually clustered. Unlimited mode does not keep a tally. A restart clears the field. */
  private noteClusterRpcSpend(cost: number): void {
    if (this.config.filters.clusterRpcBudget <= 0) return;
    this.clusterRpcSpentThisProcess += cost;
  }

  /** Uses a balance already on the snapshot. Does not invent a wallet or call RPC. */
  private applyKnownDevHold(snapshot: SecuritySnapshot): void {
    if (snapshot.devHoldPct !== undefined || !snapshot.devWallet) return;
    const pct = devHoldPct(snapshot.devBalanceRaw, snapshot.supplyRaw);
    if (pct !== undefined) snapshot.devHoldPct = pct;
  }

  private async readDevBalance(snapshot: SecuritySnapshot, mint: string, now: number): Promise<void> {
    if (!snapshot.devWallet) return;
    const cached = this.devBook.fresh(mint, snapshot.devWallet, now, DEV_BALANCE_CACHE_MS);
    if (cached) {
      snapshot.devBalanceRaw = cached.latestRaw;
      snapshot.devSoldPct = devSoldPct(cached.firstRaw, cached.latestRaw);
      return;
    }
    if (snapshot.devBalanceRaw === undefined && this.rpc && snapshot.supplyRaw) {
      try {
        const balance = await this.rpc.devTokenBalanceRaw(snapshot.devWallet, mint);
        if (balance !== undefined) snapshot.devBalanceRaw = balance;
      } catch {
        // An unread balance stays unknown. The filter kills it only when the cap is on.
      }
    }
    if (snapshot.devBalanceRaw !== undefined) {
      snapshot.devSoldPct = this.devBook.observe(mint, snapshot.devWallet, snapshot.devBalanceRaw, now);
    }
  }

  /**
   * Quotes only after the other hard rules pass. A kill on LP or authority does not spend two Jupiter quotes.
   * An unproven preset on a live mint is cleared when the probe does not run.
   */
  private async maybeProbeHoneypot(candidate: TokenCandidate, snapshot: SecuritySnapshot): Promise<void> {
    if (!honeypotRequired(this.config.filters)) return;
    const otherKill = applyFilters(candidate, snapshot, this.config.filters).failures.some((failure) => failure.rule !== 'honeypot');
    if (otherKill) {
      snapshot.honeypot = undefined;
      snapshot.honeypotEvidence = undefined;
      return;
    }
    await this.quoteHoneypot(snapshot, candidate.mint);
  }

  /**
   * Buy quote WSOL -> mint, then sell quote of that token amount back to WSOL.
   * Nothing is signed or sent. A failed or missing quote stays unknown.
   */
  private async quoteHoneypot(snapshot: SecuritySnapshot, mint: string): Promise<void> {
    if (!this.http) return;
    if (snapshot.decimals === undefined) {
      snapshot.honeypot = undefined;
      snapshot.honeypotEvidence = undefined;
      return;
    }
    try {
      const buy = await jupiterQuote(this.http, this.config.execution.jupiterBaseUrl, {
        inputMint: WSOL_MINT,
        outputMint: mint,
        amountRaw: HONEYPOT_PROBE_LAMPORTS,
        slippageBps: this.config.risk.maxSlippageBps,
      });
      const boughtRaw = str(asRecord(buy)?.outAmount);
      if (!boughtRaw || !/^\d+$/.test(boughtRaw) || boughtRaw === '0') {
        snapshot.honeypot = undefined;
        snapshot.honeypotEvidence = undefined;
        return;
      }
      const sell = await jupiterQuote(this.http, this.config.execution.jupiterBaseUrl, {
        inputMint: mint,
        outputMint: WSOL_MINT,
        amountRaw: boughtRaw,
        slippageBps: this.config.risk.maxSlippageBps,
      });
      const soldRaw = str(asRecord(sell)?.outAmount);
      if (!soldRaw) {
        snapshot.honeypot = undefined;
        snapshot.honeypotEvidence = undefined;
        return;
      }
      snapshot.honeypot = honeypotFromRoundTrip({ spentRaw: HONEYPOT_PROBE_LAMPORTS, soldRaw });
      snapshot.honeypotEvidence = `round trip ${HONEYPOT_PROBE_LAMPORTS} lamports quoted ${soldRaw} lamports back`;
    } catch {
      snapshot.honeypot = undefined;
      snapshot.honeypotEvidence = undefined;
    }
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
