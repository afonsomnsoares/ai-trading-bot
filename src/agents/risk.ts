import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import { dailyPnlSol, findPosition } from '../portfolio.js';
import type { AnalystView, PortfolioState, RiskDecision, SecuritySnapshot } from '../types.js';
import { round } from '../util.js';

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
  if (pnl <= -config.risk.dailyLossLimitSol) {
    return reject([`daily PnL ${round(pnl, 4)} SOL breached -${config.risk.dailyLossLimitSol} SOL`]);
  }

  const room = (input.equitySol * config.risk.maxPortfolioPct) / 100;
  let size = Math.min(config.risk.maxPositionSol, room, portfolio.cashSol);
  if (input.spendableSol !== undefined) {
    size = Math.min(size, input.spendableSol - config.risk.feeReserveSol);
  }
  const reservedSol = portfolio.pendingConfirmations
    .filter((row) => row.side === 'buy')
    .reduce((total, row) => total + row.sizeSol, 0);
  size = round(Math.min(size, portfolio.cashSol - reservedSol), 9);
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
    },
  };
}

export interface ExitInput {
  portfolio: PortfolioState;
  marks: ReadonlyMap<string, number>;
  solPriceUsd: number;
  config: AppConfig;
  now: number;
}

/**
 * Protective sells do not consult the analyst. Daily loss does not block them.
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
    const armed = position.highWaterPriceUsd >= position.entryPriceUsd * (1 + position.trailingStopPct / 100);
    const trailPrice = position.highWaterPriceUsd * (1 - position.trailingStopPct / 100);
    const stopHit = price <= stopPrice;
    const trailHit = armed && price <= trailPrice;
    if (!stopHit && !trailHit) continue;

    const reason = stopHit
      ? `stop: price ${price} <= ${round(stopPrice, 8)}`
      : `trail: price ${price} <= ${round(trailPrice, 8)} after high ${position.highWaterPriceUsd}`;
    const sizeSol = round((position.tokenUi * price) / input.solPriceUsd, 9);
    decisions.push({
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
        tokenRaw: position.tokenRaw,
      },
    });
  }
  return decisions;
}
