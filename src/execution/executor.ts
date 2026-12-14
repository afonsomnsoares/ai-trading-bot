import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PublicKey, SystemProgram, Transaction, type Keypair, type VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import type { AppConfig } from '../config.js';
import type { ControlPlane } from '../control.js';
import type { ExecutionResult, PendingConfirmation, PortfolioState, RiskApproval, RiskDecision } from '../types.js';
import { applyBuy, applySell, findPosition, markDecisionUsed, markPending, partialSellRaw, savePortfolio } from '../portfolio.js';
import { asRecord, errorMessage, sleep, str, uiFromRaw } from '../util.js';
import { simulateFill } from './fills.js';
import { applyConfirmedFill, bookingFromBalance, dropConfirmation, failedConfirmation, rememberConfirmation } from './confirm.js';
import { chooseSubmit, sendJitoBundle, tipAccount } from './jito.js';
import { buyAmountRaw, deserializeSwap, jupiterQuote, jupiterSwapTransaction, quoteMints } from './jupiter.js';
import type { JsonClient } from '../net/http.js';

export interface ExecContext {
  now: number;
  solPriceUsd: number;
  liquidityUsd: number | undefined;
  control: ControlPlane;
  purpose: 'entry' | 'exit';
  /** freeze blocks exits while killed. stops and flatten still allow them. */
  killPolicy?: 'freeze' | 'stops' | 'flatten';
}

export interface Executor {
  execute(decision: RiskDecision, ctx: ExecContext): Promise<ExecutionResult>;
}

function rejected(decision: RiskDecision, reason: string): ExecutionResult {
  return { agent: 'executor', decisionId: decision.decisionId, mint: decision.mint, status: 'rejected', reason };
}

/**
 * Runtime gate. The type system already requires a RiskApproval at honest call sites.
 * This still rejects a forged or expired object so a cast cannot skip risk.
 */
export function gateApproval(decision: RiskDecision, ctx: ExecContext, used: readonly string[]): ExecutionResult | undefined {
  if (decision.agent !== 'risk' || decision.approved !== true) {
    return rejected(decision, 'refused: only an approved risk decision can reach the executor');
  }
  if (decision.order.mint !== decision.mint) return rejected(decision, 'refused: order mint does not match the decision');
  if (ctx.now > decision.expiresAt) return rejected(decision, 'refused: approval expired');
  if (used.includes(decision.decisionId)) return rejected(decision, 'refused: approval was already used');
  if (ctx.purpose === 'entry' && ctx.control.entriesBlocked()) return rejected(decision, 'refused: entries are blocked');
  if (ctx.purpose === 'exit' && ctx.control.exitsBlocked(ctx.killPolicy ?? 'freeze')) {
    return rejected(decision, 'refused: exits are blocked');
  }
  if (killBlocksOrder(ctx)) return rejected(decision, 'refused: kill switch is set');
  return undefined;
}

function killBlocksOrder(ctx: ExecContext): boolean {
  const policy = ctx.killPolicy ?? 'freeze';
  if (ctx.control.isMemoryStopped()) return true;
  if (!ctx.control.isKilled()) return false;
  return ctx.purpose !== 'exit' || policy === 'freeze';
}

export class PaperExecutor implements Executor {
  constructor(
    private readonly portfolio: PortfolioState,
    private readonly portfolioPath: string,
    private readonly config: AppConfig,
  ) {}

  async execute(decision: RiskDecision, ctx: ExecContext): Promise<ExecutionResult> {
    const blocked = gateApproval(decision, ctx, this.portfolio.usedDecisionIds);
    if (blocked) return blocked;
    const approval = decision as RiskApproval;

    if (approval.order.side === 'buy' && this.portfolio.cashSol + 1e-9 < approval.order.sizeSol) {
      return rejected(approval, 'refused: cash is below the approved size');
    }
    const position = findPosition(this.portfolio, approval.mint);
    if (approval.order.side === 'sell' && !position) return rejected(approval, 'refused: no position to sell');

    const partialRaw = partialSellRaw(approval.order.tokenRaw, position?.tokenRaw);
    const outcome = simulateFill({
      side: approval.order.side,
      sizeSol: approval.order.sizeSol,
      tokenUi:
        approval.order.side === 'sell' && partialRaw
          ? uiFromRaw(partialRaw, approval.order.decimals)
          : (position?.tokenUi ?? 0),
      priceUsd: approval.order.referencePriceUsd,
      liquidityUsd: ctx.liquidityUsd,
      solPriceUsd: ctx.solPriceUsd,
      feeBps: this.config.paper.feeBps,
      priorityFeeSol:
        approval.order.side === 'sell' ? this.config.paper.exitPriorityFeeSol : this.config.paper.priorityFeeSol,
      impactFloorBps: this.config.paper.impactFloorBps,
      maxSlippageBps: approval.order.maxSlippageBps,
      decimals: approval.order.decimals,
      purpose: ctx.purpose,
    });
    if (!outcome.ok) return rejected(approval, outcome.reason);

    if (approval.order.side === 'buy') {
      applyBuy(
        this.portfolio,
        {
          mint: approval.mint,
          symbol: approval.symbol,
          decimals: approval.order.decimals,
          tokenRaw: outcome.fill.tokenRaw,
          tokenUi: outcome.fill.tokenUi,
          entryPriceUsd: outcome.fill.execPriceUsd,
          entrySol: outcome.fill.sol,
          openedAt: ctx.now,
          highWaterPriceUsd: outcome.fill.execPriceUsd,
          stopLossPct: approval.order.stopLossPct,
          trailingStopPct: approval.order.trailingStopPct,
          priceMisses: 0,
          entryTokenRaw: outcome.fill.tokenRaw,
          devWallet: approval.order.devWallet,
          devBalanceRaw: approval.order.devBalanceRaw,
          tag: approval.order.tag,
        },
        outcome.fill.sol,
        approval.decisionId,
      );
    } else {
      applySell(this.portfolio, approval.mint, outcome.fill, approval.decisionId, partialRaw);
    }

    await savePortfolio(this.portfolioPath, this.portfolio);
    return {
      agent: 'executor',
      decisionId: approval.decisionId,
      mint: approval.mint,
      status: 'filled',
      reason: outcome.note,
      fill: outcome.fill,
    };
  }
}

export interface LiveBroadcaster {
  sendRawTransaction(raw: Uint8Array): Promise<string>;
  signatureState(signature: string): Promise<'confirmed' | 'failed' | 'pending'>;
  /** Raw token amount the owner holds. Absent means the adapter cannot read a wallet delta. */
  tokenBalance?(owner: string, mint: string): Promise<string | undefined>;
}

export class LiveExecutor implements Executor {
  constructor(
    private readonly options: {
      config: AppConfig;
      http: JsonClient;
      chain: LiveBroadcaster;
      /** Present only in session-key mode. Paper mode never constructs this class. */
      signer: Keypair | undefined;
      portfolio: PortfolioState;
      portfolioPath: string;
      now?: () => number;
    },
  ) {}

  async execute(decision: RiskDecision, ctx: ExecContext): Promise<ExecutionResult> {
    const blocked = gateApproval(decision, ctx, this.options.portfolio.usedDecisionIds);
    if (blocked) return blocked;
    const approval = decision as RiskApproval;
    if (killBlocksOrder(ctx)) return rejected(approval, 'refused: kill switch is set');

    const signing = this.options.config.execution.signingMode;
    if (signing === 'session-key' && !this.options.signer) {
      return { agent: 'executor', decisionId: approval.decisionId, mint: approval.mint, status: 'failed', reason: 'session key is not loaded' };
    }

    try {
      const amountRaw =
        approval.order.side === 'buy' ? buyAmountRaw(approval.order.sizeSol) : (approval.order.tokenRaw ?? '0');
      if (amountRaw === '0') {
        return { agent: 'executor', decisionId: approval.decisionId, mint: approval.mint, status: 'failed', reason: 'missing token amount' };
      }
      const quote = await jupiterQuote(this.options.http, this.options.config.execution.jupiterBaseUrl, {
        ...quoteMints(approval.order.side, approval.mint),
        amountRaw,
        slippageBps: approval.order.maxSlippageBps,
      });
      const user = this.options.signer?.publicKey.toBase58() || this.options.config.execution.publicKey;
      if (!user) {
        const outboxPath = await this.writeOutbox(approval, { quote, note: 'quote only; set execution.publicKey to build a transaction' });
        this.notePrepared(approval);
        await savePortfolio(this.options.portfolioPath, this.options.portfolio);
        return {
          agent: 'executor',
          decisionId: approval.decisionId,
          mint: approval.mint,
          status: 'prepared',
          reason: 'quote stored; no public key was configured, so no transaction was built',
          outboxPath,
        };
      }

      const level = approval.order.side === 'sell' ? this.options.config.execution.priorityLevelExit : this.options.config.execution.priorityLevel;
      const serialized = await jupiterSwapTransaction(
        this.options.http,
        this.options.config.execution.jupiterBaseUrl,
        quote,
        user,
        { level, maxLamports: this.options.config.execution.maxPriorityFeeLamports },
      );
      if (!serialized) {
        return { agent: 'executor', decisionId: approval.decisionId, mint: approval.mint, status: 'failed', reason: 'Jupiter did not return a transaction' };
      }

      if (signing !== 'session-key') {
        const outboxPath = await this.writeOutbox(approval, { swapTransaction: serialized });
        this.notePrepared(approval);
        await savePortfolio(this.options.portfolioPath, this.options.portfolio);
        return {
          agent: 'executor',
          decisionId: approval.decisionId,
          mint: approval.mint,
          status: 'prepared',
          reason: 'unsigned transaction written; nothing was broadcast',
          outboxPath,
        };
      }

      // Recheck immediately before broadcast. A freeze kill during quote-building must still win.
      // stops and flatten are allowed to broadcast the protective sell.
      if (killBlocksOrder(ctx)) {
        return rejected(approval, 'refused: stopped before broadcast');
      }
      const tx = deserializeSwap(serialized);
      tx.sign([this.options.signer!]);
      const submitted = await this.submitSigned(tx);
      const pending = pendingFrom(approval, submitted.signature, str(asRecord(quote)?.outAmount) ?? '0', ctx.now);
      rememberConfirmation(this.options.portfolio, pending);
      markDecisionUsed(this.options.portfolio, approval.decisionId);
      await savePortfolio(this.options.portfolioPath, this.options.portfolio);
      const state = await this.poll(submitted.signature);
      return this.finishConfirmation(pending, state, submitted.note);
    } catch (error) {
      const pending = this.options.portfolio.pendingConfirmations.find((row) => row.decisionId === approval.decisionId);
      if (pending) {
        return {
          agent: 'executor',
          decisionId: approval.decisionId,
          mint: approval.mint,
          status: 'confirming',
          reason: 'broadcast; the book stays unchanged until the signature confirms',
          signature: pending.signature,
        };
      }
      return {
        agent: 'executor',
        decisionId: approval.decisionId,
        mint: approval.mint,
        status: 'failed',
        reason: errorMessage(error),
      };
    }
  }

  private async poll(signature: string): Promise<'confirmed' | 'failed' | 'pending'> {
    const timeoutMs = this.options.config.execution.confirmTimeoutMs;
    const pollMs = this.options.config.execution.confirmPollMs;
    const now = this.options.now ?? Date.now;
    const started = now();
    for (;;) {
      const state = await this.options.chain.signatureState(signature);
      if (state !== 'pending') return state;
      if (now() - started >= timeoutMs) return 'pending';
      await sleep(pollMs);
    }
  }

  /**
   * Jito replaces sendRawTransaction. The stored signature is the swap's first signature.
   * A failed or timed-out send is not retried and does not fall through to RPC.
   */
  private async submitSigned(tx: VersionedTransaction): Promise<{ signature: string; note?: string }> {
    if (chooseSubmit(this.options.config.execution.submitVia) === 'jito') {
      const sig = tx.signatures[0];
      if (!sig || sig.length === 0) throw new Error('swap transaction has no signature');
      const bundle = [bs58.encode(tx.serialize())];
      const tipLamports = this.options.config.execution.jitoTipLamports;
      if (tipLamports > 0) {
        bundle.push(bs58.encode(signedTipTransfer(this.options.signer!, tipLamports, tx.message.recentBlockhash)));
      }
      const bundleId = await sendJitoBundle(this.options.http, this.options.config.execution.jitoBlockEngineUrl, bundle);
      return { signature: bs58.encode(sig), note: `Jito bundle ${bundleId}` };
    }
    const signature = await this.options.chain.sendRawTransaction(tx.serialize());
    return { signature };
  }

  private async finishConfirmation(
    pending: PendingConfirmation,
    state: 'confirmed' | 'failed' | 'pending',
    broadcastNote?: string,
  ): Promise<ExecutionResult> {
    if (state === 'pending') {
      return {
        agent: 'executor',
        decisionId: pending.decisionId,
        mint: pending.mint,
        status: 'confirming',
        reason: broadcastNote
          ? `broadcast via ${broadcastNote}; waiting for confirmation before the book is updated`
          : 'broadcast; waiting for confirmation before the book is updated',
        signature: pending.signature,
      };
    }
    dropConfirmation(this.options.portfolio, pending.signature);
    const now = this.options.now?.() ?? Date.now();
    let result: ExecutionResult;
    if (state === 'confirmed') {
      const balance = await readTokenBalance(pending, this.booking());
      result = bookConfirmed(this.options.portfolio, pending, now, balance);
      if (broadcastNote) result = { ...result, reason: `${result.reason}; ${broadcastNote}` };
    } else {
      result = failedConfirmation(pending, 'the cluster rejected the transaction; the book was not changed');
    }
    await savePortfolio(this.options.portfolioPath, this.options.portfolio);
    return result;
  }

  private booking(): WalletBooking {
    const owner = this.options.signer?.publicKey.toBase58() || this.options.config.execution.publicKey || undefined;
    return {
      bookWalletDelta: this.options.config.execution.bookWalletDelta,
      owner,
      tokenBalance: this.options.chain.tokenBalance,
    };
  }

  private notePrepared(approval: RiskApproval): void {
    markDecisionUsed(this.options.portfolio, approval.decisionId);
    if (approval.order.side === 'buy') markPending(this.options.portfolio, approval.mint);
  }

  private async writeOutbox(approval: RiskApproval, payload: unknown): Promise<string> {
    const dir = this.options.config.paths.outbox;
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${approval.decisionId}.json`);
    await writeFile(
      file,
      JSON.stringify({ decisionId: approval.decisionId, mint: approval.mint, side: approval.order.side, payload }, null, 2),
    );
    return file;
  }
}

export interface WalletBooking {
  bookWalletDelta?: boolean;
  owner?: string;
  tokenBalance?: LiveBroadcaster['tokenBalance'];
  /** Drop a still-pending signature after this many milliseconds. Zero waits forever. */
  pendingGiveUpMs?: number;
}

export async function reconcileConfirmations(
  portfolio: PortfolioState,
  chain: LiveBroadcaster,
  portfolioPath: string,
  now: number,
  opts?: WalletBooking,
): Promise<ExecutionResult[]> {
  const results: ExecutionResult[] = [];
  for (const pending of [...portfolio.pendingConfirmations]) {
    const state = await chain.signatureState(pending.signature);
    if (state === 'pending') {
      const giveUpMs = opts?.pendingGiveUpMs ?? 0;
      if (giveUpMs > 0 && now - pending.submittedAt >= giveUpMs) {
        dropConfirmation(portfolio, pending.signature);
        results.push(failedConfirmation(pending, 'confirmation timed out; the book was not changed'));
      }
      continue;
    }
    dropConfirmation(portfolio, pending.signature);
    if (state !== 'confirmed') {
      results.push(failedConfirmation(pending, 'confirmation failed; the book was not changed'));
      continue;
    }
    const balance = await readTokenBalance(pending, opts);
    results.push(bookConfirmed(portfolio, pending, now, balance));
  }
  if (results.length > 0) await savePortfolio(portfolioPath, portfolio);
  return results;
}

function bookConfirmed(
  portfolio: PortfolioState,
  pending: PendingConfirmation,
  now: number,
  balanceRaw: string | undefined,
): ExecutionResult {
  if (balanceRaw === undefined) return applyConfirmedFill(portfolio, pending, now);
  const held = findPosition(portfolio, pending.mint);
  const booked = bookingFromBalance(pending, held?.tokenRaw, balanceRaw);
  if ('unchanged' in booked) return failedConfirmation(pending, booked.unchanged);
  return applyConfirmedFill(portfolio, pending, now, booked.wallet);
}

/** Undefined means the quote stands: the flag is off, the reader is missing, or the read failed. */
async function readTokenBalance(
  pending: PendingConfirmation,
  opts: WalletBooking | undefined,
): Promise<string | undefined> {
  if (!opts?.bookWalletDelta) return undefined;
  const read = opts.tokenBalance;
  const owner = opts.owner;
  if (!read || !owner) return undefined;
  try {
    const raw = await read(owner, pending.mint);
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function signedTipTransfer(signer: Keypair, lamports: number, recentBlockhash: string): Uint8Array {
  const tx = new Transaction({ feePayer: signer.publicKey, recentBlockhash });
  tx.add(
    SystemProgram.transfer({
      fromPubkey: signer.publicKey,
      toPubkey: new PublicKey(tipAccount(Date.now())),
      lamports,
    }),
  );
  tx.sign(signer);
  return Uint8Array.from(tx.serialize());
}

function pendingFrom(approval: RiskApproval, signature: string, outAmount: string, now: number): PendingConfirmation {
  return {
    decisionId: approval.decisionId,
    signature,
    mint: approval.mint,
    symbol: approval.symbol,
    side: approval.order.side,
    submittedAt: now,
    sizeSol: approval.order.sizeSol,
    decimals: approval.order.decimals,
    tokenRaw: approval.order.tokenRaw,
    outAmount,
    referencePriceUsd: approval.order.referencePriceUsd,
    stopLossPct: approval.order.stopLossPct,
    trailingStopPct: approval.order.trailingStopPct,
    score: approval.order.score,
    devWallet: approval.order.devWallet,
    devBalanceRaw: approval.order.devBalanceRaw,
    tag: approval.order.tag,
  };
}
