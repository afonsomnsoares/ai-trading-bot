import type { PaperFill } from '../types.js';
import { rawFromUi, round } from '../util.js';

export interface FillRequest {
  side: 'buy' | 'sell';
  sizeSol: number;
  tokenUi: number;
  priceUsd: number;
  liquidityUsd: number | undefined;
  solPriceUsd: number;
  feeBps: number;
  priorityFeeSol: number;
  maxSlippageBps: number;
  decimals: number;
  /** Added to modeled impact. Entries still refuse once the total exceeds the cap. */
  impactFloorBps?: number;
  /** Entries refuse to fill through the slippage cap. Exits still fill, and say so. */
  purpose: 'entry' | 'exit';
}

export type FillOutcome = { ok: true; fill: PaperFill; note: string } | { ok: false; reason: string };

/**
 * Impact is notional / liquidity, capped at 50%. Buys pay up, sells receive less.
 * This is a model, not an exchange match.
 */
export function simulateFill(request: FillRequest): FillOutcome {
  if (!(request.priceUsd > 0) || !(request.solPriceUsd > 0)) return { ok: false, reason: 'price missing' };
  const notionalUsd =
    request.side === 'buy' ? request.sizeSol * request.solPriceUsd : request.tokenUi * request.priceUsd;
  if (!(notionalUsd > 0)) return { ok: false, reason: 'size is zero' };

  const liquidity = request.liquidityUsd && request.liquidityUsd > 0 ? request.liquidityUsd : undefined;
  const assumed = liquidity ?? Math.max(notionalUsd * 20, 1_000);
  const ratio = notionalUsd / assumed;
  // The squared term charges thin pools more than a straight line. Under $1,000, add 150 bps. Still capped at 50%.
  const veryThin = liquidity !== undefined && liquidity < 1_000;
  const impact = Math.min(0.5, ratio + ratio * ratio + (veryThin ? 0.015 : 0));
  const impactBps = Math.round(impact * 10_000) + (request.impactFloorBps ?? 0);
  const thin = veryThin ? ' very thin pool' : liquidity !== undefined && liquidity < 5_000 ? ' thin pool' : '';
  const assumedNote = liquidity === undefined ? ' liquidity was unknown, so a synthetic pool was used' : thin;

  if (request.purpose === 'entry' && impactBps > request.maxSlippageBps) {
    return { ok: false, reason: `impact ${impactBps} bps exceeds max ${request.maxSlippageBps} bps` };
  }

  const worse = request.side === 'buy' ? 1 + impact : 1 - impact;
  const execPriceUsd = request.priceUsd * worse;
  if (!(execPriceUsd > 0)) return { ok: false, reason: 'execution price collapsed' };

  if (request.side === 'buy') {
    const feeSol = round(request.sizeSol * (request.feeBps / 10_000) + request.priorityFeeSol, 9);
    const netSol = request.sizeSol - feeSol;
    if (!(netSol > 0)) return { ok: false, reason: 'fees consume the order' };
    const tokenUi = (netSol * request.solPriceUsd) / execPriceUsd;
    const note =
      impactBps > request.maxSlippageBps
        ? `filled through slippage (${impactBps} bps).${assumedNote}`
        : `paper buy impact ${impactBps} bps.${assumedNote}`;
    return {
      ok: true,
      note,
      fill: {
        side: 'buy',
        sol: round(request.sizeSol, 9),
        tokenUi,
        tokenRaw: rawFromUi(tokenUi, request.decimals),
        execPriceUsd,
        impactBps,
        feeSol,
      },
    };
  }

  const grossSol = (request.tokenUi * execPriceUsd) / request.solPriceUsd;
  const feeSol = round(grossSol * (request.feeBps / 10_000) + request.priorityFeeSol, 9);
  const netSol = round(grossSol - feeSol, 9);
  if (!(netSol > 0)) return { ok: false, reason: 'fees consume the exit' };
  const note =
    impactBps > request.maxSlippageBps
      ? `exit filled through slippage (${impactBps} bps).${assumedNote}`
      : `paper sell impact ${impactBps} bps.${assumedNote}`;
  return {
    ok: true,
    note,
    fill: {
      side: 'sell',
      sol: netSol,
      tokenUi: request.tokenUi,
      tokenRaw: rawFromUi(request.tokenUi, request.decimals),
      execPriceUsd,
      impactBps,
      feeSol,
    },
  };
}
