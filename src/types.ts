/**
 * Core contracts.
 *
 * Role separation is structural: only a RiskApproval (approved: true, agent: 'risk')
 * can be passed to the executor. Scout, Filter, and Analyst types have no approval field.
 */

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export const LIVE_CONFIRM_PHRASE = 'I_UNDERSTAND_I_CAN_LOSE_EVERYTHING';

export type SourceId = 'dexscreener' | 'pumpfun' | 'raydium' | 'geckoterminal' | 'fixture' | 'copy' | 'pumpstream';

export type SigningMode = 'prepare-only' | 'session-key';

/** Discovery output. No score and no permission to trade. */
export interface TokenCandidate {
  mint: string;
  symbol: string;
  name: string;
  source: SourceId;
  pairAddress?: string;
  dex?: string;
  priceUsd?: number;
  liquidityUsd?: number;
  volume5mUsd?: number;
  volume24hUsd?: number;
  buys5m?: number;
  sells5m?: number;
  uniqueBuyers5m?: number;
  priceChange5mPct?: number;
  createdAtMs?: number;
  /** Explicit source evidence only. Absence is not a pass. */
  lpBurnedOrLocked?: boolean;
  lpEvidence?: string;
  lpMint?: string;
  /** Explicit source evidence only. The enricher may fill a labeled proxy later. */
  bundlePct?: number;
  bundleEvidence?: string;
  /** Real holder count from a source that publishes one. Not the top-10 sample size. */
  holderCount?: number;
  /**
   * Pump.fun bonding-curve progress, 0–100. `complete` means the curve is filled.
   * Neither value is evidence that LP was burned or locked.
   */
  bondingProgressPct?: number;
  bondingComplete?: boolean;
  /** Placeholder for a later social/X signal. It is never a filter pass. */
  socialNote?: string;
  /** 0–100 when a social source scored this mint. Absence is not a pass. */
  socialScore?: number;
  /** organic, shill, mixed, or thin. Absence is not a pass. */
  narrativeLabel?: 'organic' | 'shill' | 'mixed' | 'thin';
  socialBreakdown?: string;
  theme?: string;
  devHoldPct?: number;
  devWallet?: string;
  devBalanceRaw?: string;
  transferTaxPct?: number;
  block0SniperPct?: number;
  honeypot?: 'clean' | 'trap';
  honeypotEvidence?: string;
  /** Percent of the first observed dev balance that has been sold. Unknown stays unknown. */
  devSoldPct?: number;
  /** True only when the bonding curve is complete and a pool exists. Not an approval. */
  migrationReady?: boolean;
  /** Watched wallets that bought this mint. A hit is a candidate, not an approval. */
  copyTradeHits?: number;
  /**
   * Offline fixture payload. Honored only when source === 'fixture' and mode is paper.
   * Live mode refuses to boot if the fixture source is enabled.
   */
  hint?: SecuritySnapshot;
}

export interface ScoutReport {
  agent: 'scout';
  runId: string;
  discovered: TokenCandidate[];
  errors: Array<{ source: SourceId; message: string }>;
  timings: Array<{ source: SourceId; ms: number; ok: boolean }>;
}

/**
 * Facts the filter and analyst are allowed to see.
 * `undefined` means unknown. Hard rules treat unknown as a kill.
 */
export interface SecuritySnapshot {
  mintValid: boolean;
  mintAuthority: string | null | undefined;
  freezeAuthority: string | null | undefined;
  supplyRaw: string | undefined;
  decimals: number | undefined;
  liquidityUsd: number | undefined;
  volume5mUsd: number | undefined;
  volume24hUsd: number | undefined;
  top10HolderPct: number | undefined;
  largestHolderPct: number | undefined;
  bundlePct: number | undefined;
  bundleEvidence: string | undefined;
  /** 0–100 confidence that the early wallets are one actor. Undefined means the sample was not read. */
  clusterScore?: number;
  clusterEvidence?: string;
  /** Wallets in the linked group. Zero is a real reading. Absence means the sample was not read. */
  clusterWalletCount?: number;
  /** What linked those wallets. Absence means the sample was not read. */
  clusterLink?: 'fee payer' | 'funding' | 'transfer' | 'timing' | 'none';
  /** Distinct wallets in the sample the cluster was scored against. */
  clusterSample?: number;
  lpBurnedOrLocked: boolean | undefined;
  lpEvidence: string | undefined;
  uniqueBuyers5m: number | undefined;
  buys5m: number | undefined;
  sells5m: number | undefined;
  priceUsd: number | undefined;
  priceChange5mPct: number | undefined;
  ageSec: number | undefined;
  holderCount: number | undefined;
  smartMoneyHits: number | undefined;
  topHolderOwners: string[] | undefined;
  /** Present only as context. The filter does not treat this as LP evidence. */
  bondingProgressPct?: number;
  bondingComplete?: boolean;
  socialNote?: string;
  socialScore?: number;
  narrativeLabel?: 'organic' | 'shill' | 'mixed' | 'thin';
  socialBreakdown?: string;
  theme?: string;
  devHoldPct?: number;
  devWallet?: string;
  devBalanceRaw?: string;
  transferTaxPct?: number;
  /** Share of early flow sitting in the first slot. Unknown stays unknown. */
  block0SniperPct?: number;
  honeypot?: 'clean' | 'trap';
  honeypotEvidence?: string;
  /** Percent of the first observed dev balance that has been sold. Not a kill unless configured. */
  devSoldPct?: number;
  migrationReady?: boolean;
  copyTradeHits?: number;
  /** Discovery source. Used only as an optional exposure tag. */
  tag?: string;
}

export interface FilterFailure {
  rule: string;
  reason: string;
}

/** Terminal for this candidate when decision is 'kill'. Later agents must not see it. */
export interface FilterVerdict {
  agent: 'filter';
  mint: string;
  symbol: string;
  decision: 'pass' | 'kill';
  failures: FilterFailure[];
  observations: string[];
}

/** A score is not an approval. This type intentionally has no `approved` field. */
export interface AnalystView {
  agent: 'analyst';
  mint: string;
  symbol: string;
  score: number;
  /** Quantitative score before an optional AI adjustment. Absent when AI did not run. */
  baseScore?: number;
  /** Clamped model nudge. It cannot approve, reject, or waive a kill. */
  aiAdjustment?: number;
  aiReason?: string;
  factors: Array<{ name: string; raw: number; weight: number; note: string }>;
}

export interface OrderIntent {
  mint: string;
  symbol: string;
  side: 'buy' | 'sell';
  sizeSol: number;
  /** Spot used for the decision. Paper fills worsen this by modeled impact. */
  referencePriceUsd: number;
  maxSlippageBps: number;
  stopLossPct: number;
  trailingStopPct: number;
  /** Null on protective sells, which do not need a fresh analyst score. */
  score: number | null;
  decimals: number;
  tokenRaw: string | null;
  /** Sells only. Absent means the whole position. */
  exitKind?: 'stop' | 'trail' | 'take-profit' | 'timer' | 'dev-sell' | 'flatten';
  devWallet?: string;
  devBalanceRaw?: string;
  tag?: string;
}

export type RiskDecision =
  | {
      agent: 'risk';
      approved: false;
      mint: string;
      symbol: string;
      decisionId: string;
      reasons: string[];
    }
  | {
      agent: 'risk';
      approved: true;
      mint: string;
      symbol: string;
      decisionId: string;
      reasons: string[];
      order: OrderIntent;
      issuedAt: number;
      expiresAt: number;
    };

export type RiskApproval = Extract<RiskDecision, { approved: true }>;

export interface PaperFill {
  side: 'buy' | 'sell';
  sol: number;
  tokenUi: number;
  tokenRaw: string;
  execPriceUsd: number;
  impactBps: number;
  feeSol: number;
}

export type ExecutionStatus = 'filled' | 'prepared' | 'rejected' | 'failed' | 'confirming';

export interface ExecutionResult {
  agent: 'executor';
  decisionId: string;
  mint: string;
  status: ExecutionStatus;
  reason: string;
  /** Absolute percent gap between the Jupiter quote and the wallet balance. Absent when the quote was kept. */
  balanceDeviationPct?: number;
  fill?: PaperFill;
  /** Gitignored path of an unsigned transaction, when one was built. */
  outboxPath?: string;
  signature?: string;
}

export interface Position {
  mint: string;
  symbol: string;
  decimals: number;
  tokenRaw: string;
  tokenUi: number;
  entryPriceUsd: number;
  entrySol: number;
  openedAt: number;
  highWaterPriceUsd: number;
  stopLossPct: number;
  trailingStopPct: number;
  priceMisses: number;
  /** Last successful mark from a tick. Absent until a price has been seen. */
  lastMarkPriceUsd?: number;
  /** Amount bought. Partial sells reduce tokenRaw and leave this in place. */
  entryTokenRaw?: string;
  devWallet?: string;
  /** Dev token balance observed at entry. A later drop can arm a dev-sell exit. */
  devBalanceRaw?: string;
  /** Discovery source, copied from the order so later buys can share a cap. */
  tag?: string;
}

/** A live transaction that has been broadcast and is not in the book yet. */
export interface PendingConfirmation {
  decisionId: string;
  signature: string;
  mint: string;
  symbol: string;
  side: 'buy' | 'sell';
  submittedAt: number;
  sizeSol: number;
  decimals: number;
  tokenRaw: string | null;
  /** Jupiter quote output: token base units on a buy, lamports on a sell. */
  outAmount: string;
  referencePriceUsd: number;
  stopLossPct: number;
  trailingStopPct: number;
  score: number | null;
  devWallet?: string;
  devBalanceRaw?: string;
  tag?: string;
}

export interface PortfolioState {
  cashSol: number;
  realizedPnlSol: number;
  dayKey: string;
  dayStartEquitySol: number;
  positions: Position[];
  /** decisionIds already applied, so a replayed approval cannot fill twice. */
  usedDecisionIds: string[];
  /**
   * Mints with an unsigned live transaction sitting in the outbox.
   * They are not positions. New buys for that mint wait until this is cleared.
   */
  pendingMints: string[];
  /** Broadcasts waiting for a confirmed status before the book changes. */
  pendingConfirmations: PendingConfirmation[];
  /** Confirmed live buys on dayKey. Paper fills do not increment it. */
  liveEntriesToday?: number;
  /** Last SOL/USD price used to mark the book. Absent until a tick prices SOL. */
  lastSolPriceUsd?: number;
}

export interface TickSummary {
  runId: string;
  stopped: boolean;
  paused: boolean;
  discovered: number;
  sourceErrors: number;
  killed: number;
  scored: number;
  entriesApproved: number;
  exitsApproved: number;
  filled: number;
  prepared: number;
  confirming: number;
  rejected: number;
  sourceErrorDetails: string[];
  sourceTimings: Array<{ source: SourceId; ms: number; ok: boolean }>;
  notes: string[];
}
