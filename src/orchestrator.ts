import { randomUUID } from 'node:crypto';
import { withAiAdjustment } from './ai/score.js';
import { analyze } from './agents/analyst.js';
import { challenge } from './agents/challenger.js';
import { planExit } from './agents/exitPlanner.js';
import { applyFilters, socialMode } from './agents/filter.js';
import { record } from './agents/logger.js';
import type { NarrationBrief } from './agents/narrator.js';
import { decideEntry, decideExits, effectiveDailyLossLimit, flattenPositions } from './agents/risk.js';
import { groupByTheme } from './agents/theme.js';
import { scout } from './agents/scout.js';
import type { AppConfig } from './config.js';
import type { ControlPlane } from './control.js';
import type { ExecContext, Executor } from './execution/executor.js';
import type { Journal } from './journal.js';
import { log } from './log.js';
import { dailyPnlSol, markEquitySol, rollDay, savePortfolio } from './portfolio.js';
import type { SourceBreaker } from './sources/breaker.js';
import { saveDevBook } from './sources/devWallet.js';
import type { Enricher, MemoryHolderBook } from './sources/enrich.js';
import { saveHolderBook } from './sources/enrich.js';
import type { MarketSource } from './sources/index.js';
import { detectRotation, narrativeFromPosts, narrativeWatch, socialJournalPayload } from './sources/narrative.js';
import { clusterJournalPayload, saveClusterBook } from './sources/ownership.js';
import { socialScoreFromPosts, type SocialPost } from './sources/xSearch.js';
import type { AnalystView, ExecutionResult, PortfolioState, RiskDecision, SecuritySnapshot, TickSummary, TokenCandidate } from './types.js';
import { errorMessage, round } from './util.js';

export interface Runtime {
  config: AppConfig;
  control: ControlPlane;
  journal: Journal;
  portfolio: PortfolioState;
  sources: MarketSource[];
  enricher: Enricher;
  executor: Executor;
  holders: MemoryHolderBook;
  now: () => number;
  solPrice: () => Promise<{ usd: number; stale: boolean }>;
  mark: (mint: string) => Promise<number | undefined>;
  /** Keep a price the sources just published, so an open position can be marked without another HTTP call. */
  rememberPrice: (mint: string, priceUsd: number | undefined) => void;
  narrate: (brief: NarrationBrief) => Promise<string | null>;
  /** Optional. A null result leaves the quantitative score unchanged. Cannot unkill a mint. */
  adjustScore?: (view: AnalystView) => Promise<{ adjustment: number; reason: string } | null>;
  /** Latest raw token balance for a dev wallet. A miss does not sell. */
  readDevBalance?: (wallet: string, mint: string) => Promise<string | undefined>;
  /** Recent public posts for a mint, ticker, and name. A miss leaves the social score unknown. */
  searchX?: (query: { mint: string; symbol?: string; name?: string }) => Promise<readonly SocialPost[]>;
  /** Themes seen on the previous tick. Used only to notice a rotation. */
  lastThemes?: string[];
  /** Settles live signatures that were broadcast and not yet written into the book. */
  reconcile?: () => Promise<ExecutionResult[]>;
  /** Skips a source after repeated failures. Optional so tests can omit it. */
  sourceBreaker?: SourceBreaker;
  spendableSol: () => Promise<number | undefined>;
  /** Live mode journals an intent before execution so a crash is visible on the next start. */
  modeLiveIntent: boolean;
}

export async function runTick(rt: Runtime): Promise<TickSummary> {
  const runId = randomUUID();
  const now = rt.now();
  const notes: string[] = [];
  const summary = emptySummary(runId);

  if (rt.reconcile) {
    for (const result of await rt.reconcile()) {
      await record(rt.journal, runId, now, 'execution', result);
      if (
        result.balanceDeviationPct !== undefined &&
        result.balanceDeviationPct >= rt.config.execution.balanceDeviationAlertPct
      ) {
        notes.push(`balance deviation ${result.balanceDeviationPct}% on ${result.mint}`);
      }
      countResult(summary, result.status);
    }
  }

  if (rt.control.isKilled()) {
    await handleKill(rt, summary, notes);
    return summary;
  }

  const sol = await rt.solPrice();
  if (sol.stale) notes.push('SOL price is the configured fallback; new entries are blocked');

  const discovered = await scout(rt.sources, rt.config.maxCandidatesPerTick, runId, rt.sourceBreaker, now);
  summary.discovered = discovered.discovered.length;
  summary.sourceErrors = discovered.errors.length;
  summary.sourceErrorDetails = discovered.errors.map((error) => `${error.source}: ${error.message}`);
  summary.sourceTimings = discovered.timings;
  for (const candidate of discovered.discovered) rt.rememberPrice(candidate.mint, candidate.priceUsd);
  await record(rt.journal, runId, now, 'scout', {
    count: discovered.discovered.length,
    mints: discovered.discovered.map((candidate) => candidate.mint),
    errors: discovered.errors,
    timings: discovered.timings,
  });
  if (rt.control.isKilled()) {
    await handleKill(rt, summary, notes);
    return summary;
  }

  const marks = new Map<string, number>();
  for (const position of rt.portfolio.positions) {
    const price = await rt.mark(position.mint);
    if (price === undefined) {
      position.priceMisses += 1;
      notes.push(`no price for ${position.symbol}; misses=${position.priceMisses}`);
      if (position.priceMisses >= 3 && !rt.control.isPaused()) {
        rt.control.pause('a position could not be priced three times');
        notes.push('entries paused because a position could not be priced');
      }
      continue;
    }
    position.priceMisses = 0;
    marks.set(position.mint, price);
    if (price > position.highWaterPriceUsd) position.highWaterPriceUsd = price;
  }

  const equity = markEquitySol(rt.portfolio, marks, sol.usd);
  if (equity === undefined) notes.push('equity unknown because a position has no mark; new entries blocked');
  else rollDay(rt.portfolio, equity, now);
  if (equity !== undefined && dailyPnlSol(rt.portfolio, equity) <= -effectiveDailyLossLimit(rt.config)) {
    notes.push('daily loss limit is breached; new entries stay blocked');
    if (rt.config.risk.pauseEntriesOnDailyLoss && !rt.control.isPaused()) {
      rt.control.pause('daily loss limit');
    }
  }

  if (!rt.control.exitsBlocked(rt.config.risk.onKill)) {
    const devBalances = await readOpenDevBalances(rt);
    if (rt.config.risk.exitPlanner) {
      for (const position of rt.portfolio.positions) {
        const price = marks.get(position.mint);
        if (price === undefined) continue;
        const plan = planExit(position, price, rt.config);
        if (plan) await record(rt.journal, runId, now, 'exit-plan', plan);
      }
    }
    const exits = decideExits({
      portfolio: rt.portfolio,
      marks,
      solPriceUsd: sol.usd,
      config: rt.config,
      now,
      devBalances,
    });
    for (const decision of exits) {
      if (rt.control.exitsBlocked()) break;
      summary.exitsApproved += 1;
      const result = await finishDecision(rt, runId, now, decision, {
        now,
        solPriceUsd: sol.usd,
        liquidityUsd: undefined,
        control: rt.control,
        purpose: 'exit',
        killPolicy: rt.config.risk.onKill,
      });
      countResult(summary, result);
    }
  } else if (rt.portfolio.positions.length > 0) {
    notes.push('exits are blocked; open positions were not closed by this process');
  }

  if (rt.control.shouldStopLoop()) {
    summary.stopped = true;
    summary.notes = notes;
    await rememberMarks(rt, runId, now, marks, sol.usd);
    await persist(rt);
    return summary;
  }

  let entriesBlocked = rt.control.entriesBlocked() || sol.stale || equity === undefined;
  let blockReason = rt.control.entriesBlocked()
    ? (rt.control.killReason() ?? 'entries paused')
    : sol.stale
      ? 'SOL price is stale'
      : 'equity unknown';
  let spendable: number | undefined;
  if (!entriesBlocked && rt.modeLiveIntent) {
    spendable = await rt.spendableSol();
    if (spendable === undefined) {
      entriesBlocked = true;
      blockReason = 'wallet balance unavailable; new entries blocked';
    }
  }

  const themes: Array<{ mint: string; symbol: string; theme: string }> = [];
  for (const candidate of discovered.discovered) {
    if (rt.control.shouldStopLoop()) {
      summary.stopped = true;
      break;
    }
    try {
      const outcome = await processCandidate(rt, runId, candidate, {
        equitySol: equity,
        solPriceUsd: sol.usd,
        spendableSol: spendable,
        entriesBlocked,
        blockReason,
        themes,
      });
      if (outcome === 'killed') summary.killed += 1;
      if (outcome !== 'killed') summary.scored += 1;
      if (outcome === 'filled' || outcome === 'prepared' || outcome === 'confirming') summary.entriesApproved += 1;
      if (outcome === 'filled') summary.filled += 1;
      if (outcome === 'prepared') summary.prepared += 1;
      if (outcome === 'confirming') summary.confirming += 1;
      if (outcome === 'rejected') summary.rejected += 1;
    } catch (error) {
      notes.push(`${candidate.symbol}: ${errorMessage(error)}`);
      if (rt.control.isKilled()) {
        summary.stopped = true;
        break;
      }
    }
  }

  const watch = narrativeWatch(themes);
  if (watch) await record(rt.journal, runId, now, 'narrative', watch);
  for (const group of groupByTheme(themes.map((hit) => ({ mint: hit.mint, symbol: hit.symbol, text: hit.theme })))) {
    await record(rt.journal, runId, now, 'theme', group);
  }
  const rotation = detectRotation(rt.lastThemes ?? [], [...new Set(themes.map((hit) => hit.theme))]);
  if (rotation) await record(rt.journal, runId, now, 'theme', rotation);
  rt.lastThemes = [...new Set(themes.map((hit) => hit.theme))];

  summary.paused = rt.control.isPaused();
  summary.notes = notes;
  await rememberMarks(rt, runId, now, marks, sol.usd);
  await persist(rt);
  log.info(summary, 'tick complete');
  return summary;
}

async function fillSocial(
  rt: Runtime,
  runId: string,
  now: number,
  candidate: TokenCandidate,
  snap: SecuritySnapshot,
): Promise<void> {
  if (socialMode(rt.config.filters) !== 'score' || snap.socialScore !== undefined || !rt.searchX) return;
  let narrative: ReturnType<typeof narrativeFromPosts> = undefined;
  try {
    const posts = await rt.searchX({ mint: candidate.mint, symbol: candidate.symbol, name: candidate.name });
    narrative = narrativeFromPosts(posts);
    if (narrative) {
      snap.socialScore = narrative.score;
      snap.narrativeLabel = narrative.label;
      snap.socialBreakdown = narrative.note;
      if (narrative.theme) snap.theme = narrative.theme;
    } else {
      const scored = socialScoreFromPosts(posts);
      if (scored !== undefined) snap.socialScore = scored;
    }
  } catch {
    // A failed search is unknown. It does not kill and it does not approve.
    return;
  }
  if (!narrative) return;
  await record(rt.journal, runId, now, 'social', socialJournalPayload(candidate.mint, candidate.symbol, narrative));
}

/** Why the cluster scored this way. Writing the line does not change the score or waive a kill. */
async function journalCluster(
  rt: Runtime,
  runId: string,
  now: number,
  candidate: TokenCandidate,
  snap: SecuritySnapshot,
): Promise<void> {
  if (snap.clusterScore === undefined) return;
  const remembered = rt.enricher.clusters?.get(candidate.mint, now, rt.config.filters.clusterCacheMs);
  const cluster = remembered && remembered.score === snap.clusterScore ? remembered : undefined;
  await record(
    rt.journal,
    runId,
    now,
    'cluster',
    clusterJournalPayload(candidate.mint, candidate.symbol, {
      score: snap.clusterScore,
      walletCount: cluster?.walletCount ?? snap.clusterWalletCount,
      link: cluster?.link ?? snap.clusterLink,
      sample: cluster?.sample ?? snap.clusterSample,
      reason: cluster?.reason ?? snap.clusterEvidence,
      wallets: cluster?.wallets,
    }),
  );
}

async function readOpenDevBalances(rt: Runtime): Promise<Map<string, string>> {
  const balances = new Map<string, string>();
  if (!(rt.config.risk.devSellDropPct > 0) || !rt.readDevBalance) return balances;
  for (const position of rt.portfolio.positions) {
    if (!position.devWallet) continue;
    try {
      const raw = await rt.readDevBalance(position.devWallet, position.mint);
      if (raw !== undefined) balances.set(position.mint, raw);
    } catch {
      // An unread dev balance is not a sell.
    }
  }
  return balances;
}

interface CandidateContext {
  equitySol: number | undefined;
  solPriceUsd: number;
  spendableSol: number | undefined;
  entriesBlocked: boolean;
  blockReason: string | undefined;
  themes?: Array<{ mint: string; symbol: string; theme: string }>;
}

export async function processCandidate(
  rt: Runtime,
  runId: string,
  candidate: TokenCandidate,
  ctx: CandidateContext,
): Promise<'killed' | 'scored' | 'filled' | 'prepared' | 'rejected' | 'failed' | 'confirming'> {
  const now = rt.now();
  const previous = rt.holders.get(candidate.mint);
  const snap = await rt.enricher.enrich(candidate, now);
  await journalCluster(rt, runId, now, candidate, snap);
  const verdict = applyFilters(candidate, snap, rt.config.filters);
  await record(rt.journal, runId, now, 'filter', verdict);
  if (verdict.decision === 'kill') {
    const comment = await rt.narrate({
      mint: candidate.mint,
      symbol: candidate.symbol,
      killReasons: verdict.failures.map((failure) => `${failure.rule}: ${failure.reason}`),
      filterNotes: verdict.observations,
    });
    if (comment) await record(rt.journal, runId, now, 'narration', { mint: candidate.mint, comment });
    return 'killed';
  }

  await fillSocial(rt, runId, now, candidate, snap);
  if (snap.theme) ctx.themes?.push({ mint: candidate.mint, symbol: candidate.symbol, theme: snap.theme });

  let view = analyze(
    candidate,
    snap,
    previous,
    rt.config.analyst,
    rt.config.risk.smartMoneyWallets,
    now,
    socialMode(rt.config.filters),
    rt.config.filters.socialWeight,
  );
  if (rt.adjustScore) {
    try {
      const adjustment = await rt.adjustScore(view);
      if (adjustment) {
        view = withAiAdjustment(view, adjustment.adjustment, rt.config.ai.maxAdjustment, adjustment.reason);
      }
    } catch {
      // The quantitative score stands. A model failure is not a kill and not an approval.
    }
  }
  await record(rt.journal, runId, now, 'analyst', view);
  const challenged = challenge(view, snap, {
    minLiquidityUsd: rt.config.filters.minLiquidityUsd,
    maxTop10HolderPct: rt.config.filters.maxTop10HolderPct,
  });
  await record(rt.journal, runId, now, 'challenger', challenged);
  if (challenged.action !== 'clear') {
    await record(rt.journal, runId, now, 'debate', {
      mint: candidate.mint,
      symbol: candidate.symbol,
      analystScore: challenged.analystScore,
      challengerScore: challenged.score,
      action: challenged.action,
      reasons: challenged.reasons,
    });
  }
  if (challenged.action === 'kill') return 'killed';
  if (challenged.action === 'reduce') {
    view = {
      ...view,
      score: challenged.score,
      factors: [
        ...view.factors,
        { name: 'challenger', raw: 0, weight: 0, note: challenged.reasons.join('. ') },
      ],
    };
  }
  if (
    rt.config.alerts.bundleWatch &&
    snap.clusterScore !== undefined &&
    snap.clusterScore >= 40 &&
    snap.clusterScore < rt.config.filters.bundleStrictScore
  ) {
    await record(rt.journal, runId, now, 'bundle-watch', {
      mint: candidate.mint,
      score: snap.clusterScore,
      note: snap.clusterEvidence ?? 'bundle score is up and still under the kill',
    });
  }
  const decision = decideEntry({
    view,
    snap,
    portfolio: rt.portfolio,
    equitySol: ctx.equitySol,
    solPriceUsd: ctx.solPriceUsd,
    spendableSol: ctx.spendableSol,
    config: rt.config,
    now,
    entriesBlocked: ctx.entriesBlocked,
    blockReason: ctx.blockReason,
  });
  if (rt.config.filters.profile === 'research') {
    await record(rt.journal, runId, now, 'risk', decision);
    await record(rt.journal, runId, now, 'execution', {
      agent: 'executor',
      decisionId: decision.decisionId,
      mint: decision.mint,
      status: 'rejected',
      reason: 'research profile observes only; nothing was filled',
    });
    return decision.approved ? 'scored' : 'rejected';
  }
  const status = await finishDecision(
    rt,
    runId,
    now,
    decision,
    {
      now,
      solPriceUsd: ctx.solPriceUsd,
      liquidityUsd: snap.liquidityUsd,
      control: rt.control,
      purpose: 'entry',
      killPolicy: rt.config.risk.onKill,
    },
    {
      factors: view.factors,
      filterNotes: verdict.observations,
      aiAdjustment: view.aiAdjustment,
      aiReason: view.aiReason,
      context: {
        profile: rt.config.filters.profile,
        honeypot: snap.honeypot,
        devSoldPct: snap.devSoldPct,
        bundleEvidence: snap.bundleEvidence,
        onKill: rt.config.risk.onKill,
      },
    },
  );
  return status;
}

async function finishDecision(
  rt: Runtime,
  runId: string,
  now: number,
  decision: RiskDecision,
  exec: ExecContext,
  narrative: NarrationBrief = {},
): Promise<'filled' | 'prepared' | 'rejected' | 'failed' | 'scored' | 'confirming'> {
  await record(rt.journal, runId, now, 'risk', decision);
  const brief: NarrationBrief = { ...narrative, decision };
  if (!decision.approved) {
    const comment = await rt.narrate(brief);
    if (comment) await record(rt.journal, runId, now, 'narration', { decisionId: decision.decisionId, comment });
    return 'rejected';
  }
  if (rt.modeLiveIntent) {
    await record(rt.journal, runId, now, 'live-intent', {
      decisionId: decision.decisionId,
      mint: decision.mint,
      side: decision.order.side,
    });
  }
  const result = await rt.executor.execute(decision, exec);
  await record(rt.journal, runId, now, 'execution', result);
  if (rt.config.execution.shadow && !rt.modeLiveIntent && result.fill) {
    await record(rt.journal, runId, now, 'shadow', {
      mint: decision.mint,
      symbol: decision.symbol,
      paperSol: result.fill.sol,
      paperPriceUsd: result.fill.execPriceUsd,
      approvedSizeSol: decision.order.sizeSol,
      referencePriceUsd: decision.order.referencePriceUsd,
      note: 'Shadow compares the paper fill with the approved order. Nothing was broadcast.',
    });
  }
  if (exec.purpose === 'entry') {
    const comment = await rt.narrate(brief);
    if (comment) await record(rt.journal, runId, now, 'narration', { decisionId: decision.decisionId, comment });
  }
  return result.status;
}

async function rememberMarks(
  rt: Runtime,
  runId: string,
  now: number,
  marks: Map<string, number>,
  solPriceUsd: number,
): Promise<void> {
  for (const position of rt.portfolio.positions) {
    let price = marks.get(position.mint);
    if (price === undefined) {
      price = await rt.mark(position.mint);
      if (price !== undefined) marks.set(position.mint, price);
    }
    if (price !== undefined && price > 0) position.lastMarkPriceUsd = price;
  }
  if (solPriceUsd > 0) rt.portfolio.lastSolPriceUsd = solPriceUsd;
  const equity = markEquitySol(rt.portfolio, marks, solPriceUsd);
  if (equity === undefined) return;
  await record(rt.journal, runId, now, 'equity', { equitySol: round(equity, 6), basis: 'mark' });
}

async function persist(rt: Runtime): Promise<void> {
  await savePortfolio(rt.config.paths.portfolio, rt.portfolio);
  await saveHolderBook(rt.config.paths.holderHistory, rt.holders);
  if (rt.enricher.devBook) await saveDevBook(rt.config.paths.devBalances, rt.enricher.devBook);
  if (rt.enricher.clusters) await saveClusterBook(rt.config.paths.clusterCache, rt.enricher.clusters);
}

async function handleKill(rt: Runtime, summary: TickSummary, notes: string[]): Promise<void> {
  const policy = rt.config.risk.onKill;
  if (policy === 'freeze') {
    summary.stopped = true;
    summary.notes = [...notes, 'kill switch is set; no exits and no entries were sent'];
    return;
  }
  const sol = await rt.solPrice();
  const now = rt.now();
  const marks = new Map<string, number>();
  for (const position of rt.portfolio.positions) {
    const price = await rt.mark(position.mint);
    if (price === undefined || !(price > 0)) {
      notes.push(`no price for ${position.symbol}; kill did not close it`);
      continue;
    }
    marks.set(position.mint, price);
    if (price > position.highWaterPriceUsd) position.highWaterPriceUsd = price;
  }
  const exits =
    policy === 'flatten'
      ? flattenPositions({ portfolio: rt.portfolio, marks, solPriceUsd: sol.usd, config: rt.config, now })
      : decideExits({
          portfolio: rt.portfolio,
          marks,
          solPriceUsd: sol.usd,
          config: rt.config,
          now,
          devBalances: await readOpenDevBalances(rt),
        });
  for (const decision of exits) {
    summary.exitsApproved += 1;
    const result = await finishDecision(rt, summary.runId, now, decision, {
      now,
      solPriceUsd: sol.usd,
      liquidityUsd: undefined,
      control: rt.control,
      purpose: 'exit',
      killPolicy: policy,
    });
    countResult(summary, result);
  }
  const note =
    policy === 'flatten'
      ? 'kill switch is set; a sell was sent for each marked position'
      : 'kill switch is set; entries are blocked and stops still run';
  summary.notes = [...notes, note];
  await rememberMarks(rt, summary.runId, now, marks, sol.usd);
  await persist(rt);
}

function countResult(
  summary: TickSummary,
  status: 'filled' | 'prepared' | 'rejected' | 'failed' | 'scored' | 'confirming',
): void {
  if (status === 'filled') summary.filled += 1;
  if (status === 'prepared') summary.prepared += 1;
  if (status === 'confirming') summary.confirming += 1;
  if (status === 'rejected' || status === 'failed') summary.rejected += 1;
}

function emptySummary(runId: string): TickSummary {
  return {
    runId,
    stopped: false,
    paused: false,
    discovered: 0,
    sourceErrors: 0,
    killed: 0,
    scored: 0,
    entriesApproved: 0,
    exitsApproved: 0,
    filled: 0,
    prepared: 0,
    confirming: 0,
    rejected: 0,
    sourceErrorDetails: [],
    sourceTimings: [],
    notes: [],
  };
}
