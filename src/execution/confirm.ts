import type { ExecutionResult, PendingConfirmation, PortfolioState } from '../types.js';
import { applyBuy, applySell, findPosition, partialSellRaw } from '../portfolio.js';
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

export interface WalletDelta {
  /** Raw token amount the wallet holds after a buy, or the raw amount that left on a sell. */
  tokenRaw?: string;
  /** Lamports of SOL credited by a sell. */
  solLamports?: string;
}

/** Applies a confirmed fill to the book. The caller has already removed the pending row. */
export function applyConfirmedFill(
  state: PortfolioState,
  pending: PendingConfirmation,
  now: number,
  wallet?: WalletDelta,
): ExecutionResult {
  const bookedWallet = wallet?.tokenRaw !== undefined || wallet?.solLamports !== undefined;
  if (pending.side === 'buy') {
    const tokenRaw = wallet?.tokenRaw ?? pending.outAmount;
    const tokenUi = uiFromRaw(tokenRaw, pending.decimals);
    applyBuy(
      state,
      {
        mint: pending.mint,
        symbol: pending.symbol,
        decimals: pending.decimals,
        tokenRaw,
        tokenUi,
        entryPriceUsd: pending.referencePriceUsd,
        entrySol: pending.sizeSol,
        openedAt: now,
        highWaterPriceUsd: pending.referencePriceUsd,
        stopLossPct: pending.stopLossPct,
        trailingStopPct: pending.trailingStopPct,
        priceMisses: 0,
        entryTokenRaw: tokenRaw,
        devWallet: pending.devWallet,
        devBalanceRaw: pending.devBalanceRaw,
      },
      pending.sizeSol,
      pending.decisionId,
    );
  } else {
    const sol = wallet?.solLamports
      ? Number(wallet.solLamports) / 1_000_000_000
      : Number(pending.outAmount) / 1_000_000_000;
    const held = findPosition(state, pending.mint);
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
      partialSellRaw(pending.tokenRaw, held?.tokenRaw),
    );
  }
  return {
    agent: 'executor',
    decisionId: pending.decisionId,
    mint: pending.mint,
    status: 'filled',
    reason: bookedWallet
      ? 'confirmed on chain; local position uses the wallet delta'
      : 'confirmed on chain; local position uses the Jupiter quote',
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
