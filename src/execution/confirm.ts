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
  /** Raw token amount the wallet holds after a buy. */
  tokenRaw?: string;
  /** Lamports of SOL credited by a sell. Scaled from the quote when the token debit is partial. */
  solLamports?: string;
  /** Raw tokens that left the wallet on a sell. */
  soldRaw?: string;
  /** True when the wallet moved less than the Jupiter quote or less than the whole position. */
  partial?: boolean;
}

export const QUOTE_BOOKED = 'confirmed on chain; local position uses the Jupiter quote';
export const WALLET_BOOKED = 'confirmed on chain; local position uses the wallet delta';
export const PARTIAL_BUY_BOOKED = 'confirmed on chain; partial fill, wallet balance is below the Jupiter quote';
export const PARTIAL_SELL_BOOKED =
  'confirmed on chain; partial sell booked from the wallet delta; SOL proceeds are scaled from the Jupiter quote';
export const WALLET_UNCHANGED = 'confirmed on chain but the wallet balance did not change; the book was not changed';

/**
 * Turns a post-trade token balance into a booking.
 * Buys book the wallet balance and keep the quoted SOL cost, because this reader does not see lamports leave.
 * A balance of zero, or a sell whose balance did not drop, is not a fill.
 * The balance is the whole wallet. A mint the wallet already held is booked in full.
 */
export function bookingFromBalance(
  pending: PendingConfirmation,
  heldRaw: string | undefined,
  balanceRaw: string,
): { wallet: WalletDelta } | { unchanged: string } {
  const balance = BigInt(balanceRaw);
  if (pending.side === 'buy') {
    if (balance === 0n) return { unchanged: WALLET_UNCHANGED };
    const quoted = BigInt(pending.outAmount);
    const partial = balance < quoted;
    return { wallet: { tokenRaw: balanceRaw, partial } };
  }
  const held = BigInt(heldRaw ?? '0');
  if (held <= 0n || balance >= held) return { unchanged: WALLET_UNCHANGED };
  const sold = held - balance;
  const quoteLamports = BigInt(pending.outAmount);
  const solLamports = (quoteLamports * sold) / held;
  return {
    wallet: {
      soldRaw: sold.toString(),
      solLamports: solLamports.toString(),
      partial: sold < held,
    },
  };
}

/** Applies a confirmed fill to the book. The caller has already removed the pending row. */
export function applyConfirmedFill(
  state: PortfolioState,
  pending: PendingConfirmation,
  now: number,
  wallet?: WalletDelta,
): ExecutionResult {
  const bookedWallet = wallet?.tokenRaw !== undefined || wallet?.solLamports !== undefined || wallet?.soldRaw !== undefined;
  if (pending.side === 'buy') {
    const tokenRaw = wallet?.tokenRaw ?? pending.outAmount;
    const tokenUi = uiFromRaw(tokenRaw, pending.decimals);
    state.liveEntriesToday = (state.liveEntriesToday ?? 0) + 1;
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
        tag: pending.tag,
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
        tokenRaw: wallet?.soldRaw ?? pending.tokenRaw ?? '0',
        execPriceUsd: pending.referencePriceUsd,
        impactBps: 0,
        feeSol: 0,
      },
      pending.decisionId,
      partialSellRaw(wallet?.soldRaw ?? pending.tokenRaw, held?.tokenRaw),
    );
  }
  const deviation =
    pending.side === 'buy' && wallet?.tokenRaw ? deviationPct(pending.outAmount, wallet.tokenRaw) : undefined;
  return {
    agent: 'executor',
    decisionId: pending.decisionId,
    mint: pending.mint,
    status: 'filled',
    reason: bookedReason(pending.side, wallet, bookedWallet),
    signature: pending.signature,
    ...(deviation !== undefined ? { balanceDeviationPct: deviation } : {}),
  };
}

function deviationPct(quoted: string, actual: string): number | undefined {
  try {
    const left = BigInt(quoted);
    const right = BigInt(actual);
    if (left <= 0n) return undefined;
    const gap = right > left ? right - left : left - right;
    return Number((gap * 10_000n) / left) / 100;
  } catch {
    return undefined;
  }
}

function bookedReason(side: 'buy' | 'sell', wallet: WalletDelta | undefined, bookedWallet: boolean): string {
  if (!bookedWallet || !wallet) return QUOTE_BOOKED;
  if (wallet.partial && side === 'buy') return PARTIAL_BUY_BOOKED;
  if (wallet.partial && side === 'sell') return PARTIAL_SELL_BOOKED;
  return WALLET_BOOKED;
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
