import type { ExecutionResult, PendingConfirmation, PortfolioState } from '../types.js';
import { applyBuy, applySell } from '../portfolio.js';
import { uiFromRaw } from '../util.js';

export type ConfirmState = 'confirmed' | 'failed' | 'pending';

export function interpretSignatureStatus(
  status: { err?: unknown; confirmationStatus?: string | null } | null | undefined,
): ConfirmState {
  if (!status) return 'pending';
  if (status.err) return 'failed';
  if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') return 'confirmed';
  return 'pending';
}

export function rememberConfirmation(state: PortfolioState, pending: PendingConfirmation): void {
  const existing = state.pendingConfirmations.findIndex((row) => row.signature === pending.signature);
  if (existing >= 0) state.pendingConfirmations[existing] = pending;
  else state.pendingConfirmations.push(pending);
}

export function dropConfirmation(state: PortfolioState, signature: string): PendingConfirmation | undefined {
  const index = state.pendingConfirmations.findIndex((row) => row.signature === signature);
  if (index < 0) return undefined;
  const [row] = state.pendingConfirmations.splice(index, 1);
  return row;
}

/** Applies a confirmed quote to the book. The caller has already removed the pending row. */
export function applyConfirmedFill(state: PortfolioState, pending: PendingConfirmation, now: number): ExecutionResult {
  if (pending.side === 'buy') {
    const tokenUi = uiFromRaw(pending.outAmount, pending.decimals);
    applyBuy(
      state,
      {
        mint: pending.mint,
        symbol: pending.symbol,
        decimals: pending.decimals,
        tokenRaw: pending.outAmount,
        tokenUi,
        entryPriceUsd: pending.referencePriceUsd,
        entrySol: pending.sizeSol,
        openedAt: now,
        highWaterPriceUsd: pending.referencePriceUsd,
        stopLossPct: pending.stopLossPct,
        trailingStopPct: pending.trailingStopPct,
        priceMisses: 0,
      },
      pending.sizeSol,
      pending.decisionId,
    );
  } else {
    const sol = Number(pending.outAmount) / 1_000_000_000;
    applySell(
      state,
      pending.mint,
      {
        side: 'sell',
        sol,
        tokenUi: 0,
        tokenRaw: pending.tokenRaw ?? '0',
        execPriceUsd: pending.referencePriceUsd,
        impactBps: 0,
        feeSol: 0,
      },
      pending.decisionId,
    );
  }
  return {
    agent: 'executor',
    decisionId: pending.decisionId,
    mint: pending.mint,
    status: 'filled',
    reason: 'confirmed on chain; local position uses the Jupiter quote',
    signature: pending.signature,
  };
}

export function failedConfirmation(pending: PendingConfirmation, reason: string): ExecutionResult {
  return {
    agent: 'executor',
    decisionId: pending.decisionId,
    mint: pending.mint,
    status: 'failed',
    reason,
    signature: pending.signature,
  };
}
