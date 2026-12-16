import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import { planExit } from './exitPlanner.js';
import { dailyPnlSol, findPosition } from '../portfolio.js';
import type { AnalystView, PortfolioState, Position, RiskDecision, SecuritySnapshot } from '../types.js';
import { round, uiFromRaw } from '../util.js';

export interface EntryInput {
  view: AnalystView;
  snap: SecuritySnapshot;
  portfolio: PortfolioState;
  equitySol: number | undefined;
  solPriceUsd: number | undefined;
  /** Live wallet balance, when known. Paper leaves this undefined and uses the book. */
  spendableSol: number | undefined;
  config: AppConfig;
  now: number;
  entriesBlocked: boolean;
  blockReason: string | undefined;
}

/**
 * The only place a buy can be approved. A high analyst score is not enough:
 * size, open-position count, daily loss, and the pause/kill state are applied here.
 */
export function decideEntry(input: EntryInput): RiskDecision {
  const { view, snap, portfolio, config, now } = input;
  const reject = (reasons: string[]): RiskDecision => ({
    agent: 'risk',
    approved: false,
    mint: view.mint,
    symbol: view.symbol,
    decisionId: randomUUID(),
    reasons,
  });

  if (input.entriesBlocked) return reject([input.blockReason ?? 'entries are blocked']);
  if (view.score < config.analyst.minScore) {
    return reject([`score ${view.score} is below ${config.analyst.minScore}`]);
  }
  if (snap.priceUsd === undefined || !(snap.priceUsd > 0) || snap.decimals === undefined) {
    return reject(['price or decimals missing after the filter']);
  }
  if (input.solPriceUsd === undefined || !(input.solPriceUsd > 0)) return reject(['SOL price unavailable']);
  if (input.equitySol === undefined) return reject(['open positions could not be marked; no new risk']);
  if (findPosition(portfolio, view.mint)) return reject(['mint already open']);
  if (portfolio.pendingMints.includes(view.mint)) {
    return reject(['an unsigned transaction for this mint is still pending']);
  }
  if (portfolio.pendingConfirmations.some((row) => row.mint === view.mint)) {
    return reject(['a live transaction for this mint is still waiting for confirmation']);
  }
  if (portfolio.positions.length >= config.risk.maxOpenPositions) {
    return reject([`already at max open positions (${config.risk.maxOpenPositions})`]);
  }

  const pnl = dailyPnlSol(portfolio, input.equitySol);
  const dailyLimit = effectiveDailyLossLimit(config);
  if (pnl <= -dailyLimit) {
    return reject([`daily PnL ${round(pnl, 4)} SOL breached -${dailyLimit} SOL`]);
  }
  if (config.mode === 'live' && config.execution.liveLimited.enabled) {
    const used = (portfolio.liveEntriesToday ?? 0) + portfolio.pendingConfirmations.filter((row) => row.side === 'buy').length;
    if (used >= config.execution.liveLimited.maxTradesPerDay) {
      return reject([`live limited already has ${used} buys today`]);
    }
  }

  const scale = profileScale(config);
  const room = (input.equitySol * config.risk.maxPortfolioPct * scale) / 100;
  let size = Math.min(profilePositionCap(config, view.score), room, portfolio.cashSol);
  if (input.spendableSol !== undefined) {
    size = Math.min(size, input.spendableSol - config.risk.feeReserveSol);
  }
  const reservedSol = portfolio.pendingConfirmations
    .filter((row) => row.side === 'buy')
    .reduce((total, row) => total + row.sizeSol, 0);
  size = Math.min(size, portfolio.cashSol - reservedSol);
  if (config.risk.maxSameDevSol > 0 && snap.devWallet) {
    const used = portfolio.positions
      .filter((position) => position.devWallet === snap.devWallet)
      .reduce((total, position) => total + position.entrySol, 0);
    size = Math.min(size, config.risk.maxSameDevSol - used);
  }
  if (config.mode === 'live' && config.execution.liveLimited.enabled) {
    size = Math.min(size, config.execution.liveLimited.maxTradeSol);
  }
  const tagCap = snap.tag ? config.risk.maxSolByTag[snap.tag] : undefined;
  if (tagCap !== undefined && snap.tag) {
    const used = portfolio.positions
      .filter((position) => position.tag === snap.tag)
      .reduce((total, position) => total + position.entrySol, 0);
    size = Math.min(size, tagCap - used);
  }
  size = round(size, 9);
  if (!(size >= config.risk.minPositionSol)) {
    return reject([`sized ${size} SOL is under the minimum ${config.risk.minPositionSol}`]);
  }
  if (snap.liquidityUsd !== undefined && snap.liquidityUsd > 0 && input.solPriceUsd !== undefined) {
    const impactBps =
      Math.round(((size * input.solPriceUsd) / snap.liquidityUsd) * 10_000) + config.paper.impactFloorBps;
    if (impactBps > config.risk.maxSlippageBps) {
      return reject([`estimated entry impact ${impactBps} bps exceeds ${config.risk.maxSlippageBps} bps`]);
    }
  }

  return {
    agent: 'risk',
    approved: true,
    mint: view.mint,
    symbol: view.symbol,
    decisionId: randomUUID(),
    reasons: [
      `score ${view.score}`,
      `profile ${config.filters.profile}`,
      `size ${size} SOL`,
      `equity ${round(input.equitySol, 4)} SOL`,
      `daily PnL ${round(pnl, 4)} SOL`,
    ],
    issuedAt: now,
    expiresAt: now + config.approvalTtlMs,
    order: {
      mint: view.mint,
      symbol: view.symbol,
      side: 'buy',
      sizeSol: size,
      referencePriceUsd: snap.priceUsd,
      maxSlippageBps: config.risk.maxSlippageBps,
      stopLossPct: config.risk.stopLossPct,
      trailingStopPct: config.risk.trailingStopPct,
      score: view.score,
      decimals: snap.decimals,
      tokenRaw: null,
      devWallet: snap.devWallet,
      devBalanceRaw: snap.devBalanceRaw,
      tag: snap.tag,
    },
  };
}

export interface ExitInput {
  portfolio: PortfolioState;
  marks: ReadonlyMap<string, number>;
  solPriceUsd: number;
  config: AppConfig;
  now: number;
  /** Latest dev token balance by mint. Omitted, or a missing mint, does not sell. */
  devBalances?: ReadonlyMap<string, string>;
}

type ExitKind = 'stop' | 'trail' | 'take-profit' | 'timer' | 'dev-sell' | 'flatten';

/** Full sell of every marked position. A missing price, or a pending confirmation, is left open. */
export function flattenPositions(input: ExitInput): RiskDecision[] {
  const decisions: RiskDecision[] = [];
  if (!(input.solPriceUsd > 0)) return decisions;
  for (const position of input.portfolio.positions) {
    if (input.portfolio.pendingConfirmations.some((row) => row.mint === position.mint)) continue;
    const price = input.marks.get(position.mint);
    if (price === undefined || !(price > 0)) continue;
    decisions.push(
      exitOrder(
        input,
        position,
        price,
        fullSizeSol(position, price, input.solPriceUsd),
        position.tokenRaw,
        'flatten',
        'kill switch flatten',
      ),
    );
  }
  return decisions;
}

/** Hard cap for this profile. Linear mode moves from the minimum up to that cap as the score rises. */
export function profilePositionCap(config: AppConfig, score: number): number {
  const hard = config.risk.maxPositionSol * profileScale(config);
  if (config.risk.scoreSizing !== 'linear') return hard;
  const span = Math.max(1, 100 - config.analyst.minScore);
  const t = Math.min(1, Math.max(0, (score - config.analyst.minScore) / span));
  return config.risk.minPositionSol + t * Math.max(0, hard - config.risk.minPositionSol);
}

/** Live limited uses the tighter of the two daily-loss numbers. Paper ignores that block. */
export function effectiveDailyLossLimit(config: AppConfig): number {
  if (config.mode === 'live' && config.execution.liveLimited.enabled) {
    return Math.min(config.risk.dailyLossLimitSol, config.execution.liveLimited.dailyLossLimitSol);
  }
  return config.risk.dailyLossLimitSol;
}

function profileScale(config: AppConfig): number {
  if (config.filters.profile === 'early') return config.risk.earlySizeScale;
  if (config.filters.profile === 'balanced') return config.risk.balancedSizeScale;
  return 1;
}

function trailGiveback(position: Position, config: AppConfig): number {
  const after = config.risk.trailTightenAfterPct;
  const tight = config.risk.trailTightGivebackPct;
  if (!(after > 0) || !(tight > 0) || !(tight < position.trailingStopPct)) return position.trailingStopPct;
  const stretched = position.highWaterPriceUsd >= position.entryPriceUsd * (1 + after / 100);
  return stretched ? tight : position.trailingStopPct;
}

/**
 * Protective sells do not consult the analyst. Daily loss does not block them.
 * The first match wins: stop, trail, one take-profit slice, max-hold timer, then a dev-balance drop.
 * Trail arms only after price has risen by the trail distance, so the entry print is not an instant stop.
 */
export function decideExits(input: ExitInput): RiskDecision[] {
  const decisions: RiskDecision[] = [];
  if (!(input.solPriceUsd > 0)) return decisions;

  for (const position of input.portfolio.positions) {
    if (input.portfolio.pendingConfirmations.some((row) => row.mint === position.mint)) continue;
    const price = input.marks.get(position.mint);
    if (price === undefined || !(price > 0)) continue;

    const stopPrice = position.entryPriceUsd * (1 - position.stopLossPct / 100);
    if (price <= stopPrice) {
      decisions.push(
        exitOrder(
          input,
          position,
          price,
          fullSizeSol(position, price, input.solPriceUsd),
          position.tokenRaw,
          'stop',
          `stop: price ${price} <= ${round(stopPrice, 8)}`,
        ),
      );
      continue;
    }

    const planned = input.config.risk.exitPlanner ? planExit(position, price, input.config) : undefined;
    let giveback = trailGiveback(position, input.config);
    if (planned && planned.trailingStopPct < giveback) giveback = planned.trailingStopPct;
    const armed = position.highWaterPriceUsd >= position.entryPriceUsd * (1 + position.trailingStopPct / 100);
    const trailPrice = position.highWaterPriceUsd * (1 - giveback / 100);
    if (armed && price <= trailPrice) {
      decisions.push(
        exitOrder(
          input,
          position,
          price,
          fullSizeSol(position, price, input.solPriceUsd),
          position.tokenRaw,
          'trail',
          `trail: price ${price} <= ${round(trailPrice, 8)} after high ${position.highWaterPriceUsd}`,
        ),
      );
      continue;
    }

    const steps =
      planned?.takeProfitSellPct && input.config.risk.takeProfitSteps.length === 0
        ? [{ gainPct: 30, sellPct: planned.takeProfitSellPct }]
        : input.config.risk.takeProfitSteps;
    const take = nextTakeProfit(position, price, steps);
    if (take) {
      const sizeSol = round((uiFromRaw(take.sliceRaw, position.decimals) * price) / input.solPriceUsd, 9);
      decisions.push(
        exitOrder(
          input,
          position,
          price,
          sizeSol,
          take.tokenRaw,
          'take-profit',
          `take-profit: price ${price} >= ${round(take.target, 8)}; sell ${take.sellPct}% of original`,
        ),
      );
      continue;
    }

    const maxHoldSec = input.config.risk.maxHoldSec;
    if (maxHoldSec > 0 && input.now - position.openedAt >= maxHoldSec * 1000) {
      decisions.push(
        exitOrder(
          input,
          position,
          price,
          fullSizeSol(position, price, input.solPriceUsd),
          position.tokenRaw,
          'timer',
          `timer: held ${input.now - position.openedAt}ms >= ${maxHoldSec}s`,
        ),
      );
      continue;
    }

    const dev = devSellSignal(position, input.devBalances, input.config.risk.devSellDropPct);
    if (dev) {
      decisions.push(
        exitOrder(
          input,
          position,
          price,
          fullSizeSol(position, price, input.solPriceUsd),
          position.tokenRaw,
          'dev-sell',
          `dev-sell: balance ${dev.current} dropped from ${dev.entry}`,
        ),
      );
    }
  }
  return decisions;
}

function fullSizeSol(position: Position, price: number, solPriceUsd: number): number {
  return round((position.tokenUi * price) / solPriceUsd, 9);
}

function exitOrder(
  input: ExitInput,
  position: Position,
  price: number,
  sizeSol: number,
  tokenRaw: string,
  exitKind: ExitKind,
  reason: string,
): RiskDecision {
  return {
    agent: 'risk',
    approved: true,
    mint: position.mint,
    symbol: position.symbol,
    decisionId: randomUUID(),
    reasons: [reason],
    issuedAt: input.now,
    expiresAt: input.now + input.config.approvalTtlMs,
    order: {
      mint: position.mint,
      symbol: position.symbol,
      side: 'sell',
      sizeSol,
      referencePriceUsd: price,
      maxSlippageBps: input.config.risk.maxSlippageBps,
      stopLossPct: position.stopLossPct,
      trailingStopPct: position.trailingStopPct,
      score: null,
      decimals: position.decimals,
      tokenRaw,
      exitKind,
    },
  };
}

/**
 * One slice of the original position. A raw at or above the remainder closes it
 * by passing the position's own tokenRaw.
 */
function nextTakeProfit(
  position: Position,
  price: number,
  steps: ReadonlyArray<{ gainPct: number; sellPct: number }>,
): { tokenRaw: string; sliceRaw: string; sellPct: number; target: number } | undefined {
  if (steps.length === 0) return undefined;
  const original = parseRaw(position.entryTokenRaw ?? position.tokenRaw);
  const remaining = parseRaw(position.tokenRaw);
  if (original === undefined || remaining === undefined || original <= 0n || remaining <= 0n) return undefined;

  let cumulative = 0;
  for (const step of steps) {
    cumulative += step.sellPct;
    const target = position.entryPriceUsd * (1 + step.gainPct / 100);
    if (price < target) continue;
    if (!stillBelowCumulative(remaining, original, cumulative)) continue;
    let slice = percentOfRaw(original, step.sellPct);
    if (slice > remaining) slice = remaining;
    if (slice <= 0n) continue;
    return {
      tokenRaw: slice >= remaining ? position.tokenRaw : slice.toString(),
      sliceRaw: slice.toString(),
      sellPct: step.sellPct,
      target,
    };
  }
  return undefined;
}

/** `sellPct` is a percent of the original raw amount. 25 is one quarter. */
function percentOfRaw(original: bigint, sellPct: number): bigint {
  const micros = BigInt(Math.round(sellPct * 1_000_000));
  if (micros <= 0n) return 0n;
  return (original * micros) / 100_000_000n;
}

/** Already-sold percent plus 0.01 is still under the cumulative sell percent. */
function stillBelowCumulative(remaining: bigint, original: bigint, cumulativePct: number): boolean {
  const held = remaining > original ? original : remaining;
  const sold = original - held;
  const cumulative = BigInt(Math.round(cumulativePct * 1_000_000));
  return sold * 100_000_000n + original * 10_000n < cumulative * original;
}

function devSellSignal(
  position: Position,
  devBalances: ReadonlyMap<string, string> | undefined,
  dropPct: number,
): { entry: string; current: string } | undefined {
  if (!(dropPct > 0) || devBalances === undefined) return undefined;
  const entry = position.devBalanceRaw;
  const current = devBalances.get(position.mint);
  if (!isDigits(entry) || !isDigits(current)) return undefined;
  const entryRaw = BigInt(entry);
  if (entryRaw === 0n) return undefined;
  const keepBps = BigInt(Math.round((100 - dropPct) * 100));
  if (BigInt(current) * 10000n <= entryRaw * keepBps) return { entry, current };
  return undefined;
}

function parseRaw(value: string | undefined): bigint | undefined {
  if (!isDigits(value)) return undefined;
  return BigInt(value);
}

function isDigits(value: string | undefined): value is string {
  return value !== undefined && /^[0-9]+$/.test(value);
}
