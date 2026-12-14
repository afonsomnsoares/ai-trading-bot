import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { applyConfirmedFill, PARTIAL_BUY_BOOKED, PARTIAL_SELL_BOOKED, WALLET_UNCHANGED } from '../src/execution/confirm.js';
import { LiveExecutor, reconcileConfirmations } from '../src/execution/executor.js';
import { chooseSubmit, jitoTipAccounts, sendJitoBundle, tipAccount } from '../src/execution/jito.js';
import { emptyPortfolio } from '../src/portfolio.js';
import type { PendingConfirmation, RiskDecision } from '../src/types.js';

const MINT = 'GoodTokenMnt111111111111111111111111111111';
const QUOTE_REASON = 'confirmed on chain; local position uses the Jupiter quote';
const WALLET_REASON = 'confirmed on chain; local position uses the wallet delta';

describe('Jito bundle submission', () => {
  it('posts sendBundle and returns the bundle id', async () => {
    let seen: { url?: string; body?: unknown } = {};
    const bundleId = await sendJitoBundle(
      {
        async postJson(url, body) {
          seen = { url, body };
          return { jsonrpc: '2.0', id: 1, result: 'bundle-abc' };
        },
      },
      'https://example.test/bundles',
      ['signed-tx-a', 'signed-tx-b'],
    );
    assert.equal(bundleId, 'bundle-abc');
    assert.deepEqual(seen, {
      url: 'https://example.test/bundles',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'sendBundle',
        params: [['signed-tx-a', 'signed-tx-b']],
      },
    });
  });

  it('throws a secret-free error when the response has an error or no result', async () => {
    const payload = 'signed-tx-do-not-echo';
    await assert.rejects(
      () =>
        sendJitoBundle(
          {
            async postJson() {
              return { jsonrpc: '2.0', id: 1, error: { message: payload }, result: 'bundle-should-not-return' };
            },
          },
          'https://example.test/bundles',
          [payload],
        ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Jito sendBundle was rejected');
        assert.equal(error.message.includes(payload), false);
        return true;
      },
    );
    await assert.rejects(
      () =>
        sendJitoBundle(
          {
            async postJson() {
              return { jsonrpc: '2.0', id: 1 };
            },
          },
          'https://example.test/bundles',
          [payload],
        ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Jito sendBundle did not return a bundle id');
        assert.equal(error.message.includes(payload), false);
        return true;
      },
    );
  });

  it('indexes the eight public tip accounts and chooses jito only when configured', () => {
    assert.equal(jitoTipAccounts.length, 8);
    assert.equal(new Set(jitoTipAccounts).size, 8);
    assert.equal(tipAccount(0), jitoTipAccounts[0]);
    assert.equal(tipAccount(8), jitoTipAccounts[0]);
    assert.equal(tipAccount(-1), jitoTipAccounts[7]);
    assert.equal(chooseSubmit('jito'), 'jito');
    assert.equal(chooseSubmit('rpc'), 'rpc');
    assert.equal(chooseSubmit(undefined), 'rpc');
  });

  it('submits a session-key swap through Jito and does not call sendRawTransaction', async () => {
    const { executor, portfolio, sends, posts, signer } = await desk({
      submitVia: 'jito',
      tipLamports: 10_000,
    });
    const result = await executor.execute(approval(), context());
    assert.equal(sends(), 0);
    assert.equal(result.status, 'filled');
    const bundle = posts.find(isBundle);
    assert.ok(bundle);
    assert.equal(posts.filter(isBundle).length, 1);
    const txs = bundle.params[0];
    assert.equal(txs?.length, 2);
    const swap = VersionedTransaction.deserialize(bs58.decode(txs[0]!));
    const swapSig = bs58.encode(swap.signatures[0]!);
    assert.equal(result.signature, swapSig);
    assert.equal(portfolio.pendingConfirmations.length, 0);
    assert.notEqual(result.signature, 'bundle-id-test');
    assert.match(result.reason, /Jito bundle bundle-id-test/);

    const tip = Transaction.from(bs58.decode(txs[1]!));
    const ix = tip.instructions[0];
    assert.ok(ix);
    assert.equal(ix.programId.toBase58(), SystemProgram.programId.toBase58());
    assert.equal(ix.data.readBigUInt64LE(4), 10_000n);
    const dest = ix.keys.find((key) => !key.isSigner)?.pubkey.toBase58();
    assert.ok(dest);
    assert.equal((jitoTipAccounts as readonly string[]).includes(dest), true);
    assert.notEqual(dest, signer.publicKey.toBase58());
  });

  it('fails a Jito send without broadcasting on RPC or changing the book', async () => {
    const leaked = 'timeout-body-do-not-log';
    const { executor, portfolio, sends, posts } = await desk({
      submitVia: 'jito',
      tipLamports: 0,
      bundleError: leaked,
    });
    const result = await executor.execute(approval(), context());
    assert.equal(sends(), 0);
    assert.equal(posts.filter(isBundle).length, 1);
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, 'Jito sendBundle failed');
    assert.equal(result.reason?.includes(leaked), false);
    assert.equal(portfolio.cashSol, 10);
    assert.equal(portfolio.positions.length, 0);
    assert.equal(portfolio.pendingConfirmations.length, 0);
    assert.equal(portfolio.usedDecisionIds.length, 0);
  });

  it('keeps sendRawTransaction when submitVia is rpc', async () => {
    const { executor, sends, posts } = await desk({ submitVia: 'rpc' });
    const result = await executor.execute(approval(), context());
    assert.equal(sends(), 1);
    assert.equal(posts.filter(isBundle).length, 0);
    assert.equal(result.status, 'filled');
    assert.equal(result.signature, 'rpc-sig');
  });
});

describe('wallet delta booking', () => {
  it('stores a wallet token raw and keeps the quote reason when no wallet is passed', () => {
    const quoted = emptyPortfolio(10, 1);
    const quotedFill = applyConfirmedFill(quoted, pendingBuy('1000000'), 2);
    assert.equal(quoted.positions[0]?.tokenRaw, '1000000');
    assert.equal(quotedFill.reason, QUOTE_REASON);

    const booked = emptyPortfolio(10, 1);
    const bookedFill = applyConfirmedFill(booked, pendingBuy('1000000'), 2, { tokenRaw: '2500', partial: true });
    assert.equal(booked.positions[0]?.tokenRaw, '2500');
    assert.equal(booked.positions[0]?.entryTokenRaw, '2500');
    assert.equal(booked.positions[0]?.entrySol, 0.25);
    assert.equal(bookedFill.reason, PARTIAL_BUY_BOOKED);

    const full = emptyPortfolio(10, 1);
    const fullFill = applyConfirmedFill(full, pendingBuy('1000000'), 2, { tokenRaw: '1000000' });
    assert.equal(full.positions[0]?.tokenRaw, '1000000');
    assert.equal(fullFill.reason, WALLET_REASON);
  });

  it('books a confirmed buy from the wallet balance inside LiveExecutor', async () => {
    const reads: { owner: string; mint: string }[] = [];
    const { executor, portfolio, signer } = await desk({
      submitVia: 'rpc',
      bookWalletDelta: true,
      tokenBalance: async (owner, mint) => {
        reads.push({ owner, mint });
        return '4242';
      },
    });
    const result = await executor.execute(approval(), context());
    assert.equal(result.status, 'filled');
    assert.equal(result.reason, PARTIAL_BUY_BOOKED);
    assert.equal(portfolio.positions[0]?.tokenRaw, '4242');
    assert.equal(portfolio.positions[0]?.entrySol, 0.25);
    assert.deepEqual(reads, [{ owner: signer.publicKey.toBase58(), mint: MINT }]);
  });

  it('keeps the Jupiter quote when the wallet read is missing or throws', async () => {
    const missing = await desk({
      submitVia: 'rpc',
      bookWalletDelta: true,
      tokenBalance: async () => undefined,
    });
    const missingFill = await missing.executor.execute(approval(), context());
    assert.equal(missingFill.reason, QUOTE_REASON);
    assert.equal(missing.portfolio.positions[0]?.tokenRaw, '1000000');

    const thrown = await desk({
      submitVia: 'rpc',
      bookWalletDelta: true,
      tokenBalance: async () => {
        throw new Error('rpc down');
      },
    });
    const thrownFill = await thrown.executor.execute(approval(), context());
    assert.equal(thrownFill.reason, QUOTE_REASON);
    assert.equal(thrown.portfolio.positions[0]?.tokenRaw, '1000000');
  });

  it('books the quote from the existing four-argument reconcile call', async () => {
    const portfolio = emptyPortfolio(10, 1);
    portfolio.pendingConfirmations.push(pendingBuy('1000000'));
    const file = tempPortfolio();
    let reads = 0;
    const settled = await reconcileConfirmations(
      portfolio,
      {
        async sendRawTransaction() {
          return 'unused';
        },
        async signatureState() {
          return 'confirmed';
        },
        async tokenBalance() {
          reads += 1;
          return '999';
        },
      },
      file,
      2,
    );
    assert.equal(reads, 0);
    assert.equal(settled[0]?.reason, QUOTE_REASON);
    assert.equal(portfolio.positions[0]?.tokenRaw, '1000000');
  });

  it('books a buy from opts.tokenBalance and ignores a failed read', async () => {
    const booked = emptyPortfolio(10, 1);
    booked.pendingConfirmations.push(pendingBuy('1000000'));
    const bookedResult = await reconcileConfirmations(booked, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => '77',
    });
    assert.equal(booked.positions[0]?.tokenRaw, '77');
    assert.equal(bookedResult[0]?.reason, PARTIAL_BUY_BOOKED);

    const failed = emptyPortfolio(10, 1);
    failed.pendingConfirmations.push(pendingBuy('1000000'));
    const failedResult = await reconcileConfirmations(failed, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => {
        throw new Error('rpc down');
      },
    });
    assert.equal(failed.positions[0]?.tokenRaw, '1000000');
    assert.equal(failedResult[0]?.reason, QUOTE_REASON);
  });

  it('books a partial sell from the remaining balance and leaves the book alone when the balance does not move', async () => {
    const partial = heldBook();
    partial.pendingConfirmations.push(pendingSell('500000000'));
    const partialResult = await reconcileConfirmations(partial, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => '2500000',
    });
    assert.equal(partialResult[0]?.reason, PARTIAL_SELL_BOOKED);
    assert.equal(partial.positions.length, 1);
    assert.equal(partial.positions[0]?.tokenRaw, '2500000');
    assert.ok(Math.abs(partial.cashSol - 10.25) < 1e-9);

    const stuck = heldBook();
    stuck.pendingConfirmations.push(pendingSell('500000000'));
    const stuckResult = await reconcileConfirmations(stuck, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => '5000000',
    });
    assert.equal(stuckResult[0]?.status, 'failed');
    assert.equal(stuckResult[0]?.reason, WALLET_UNCHANGED);
    assert.equal(stuck.positions.length, 1);
    assert.equal(stuck.cashSol, 10);

    const unread = heldBook();
    unread.pendingConfirmations.push(pendingSell('500000000'));
    const unreadResult = await reconcileConfirmations(unread, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => {
        throw new Error('rpc down');
      },
    });
    assert.equal(unreadResult[0]?.reason, QUOTE_REASON);
    assert.equal(unread.positions.length, 0);
    assert.equal(unread.cashSol, 10.5);
  });

  it('does not book a buy when the wallet balance is zero', async () => {
    const portfolio = emptyPortfolio(10, 1);
    portfolio.pendingConfirmations.push(pendingBuy('1000000'));
    const settled = await reconcileConfirmations(portfolio, confirmedChain(), tempPortfolio(), 2, {
      bookWalletDelta: true,
      owner: 'Owner11111111111111111111111111111111111111',
      tokenBalance: async () => '0',
    });
    assert.equal(settled[0]?.status, 'failed');
    assert.equal(settled[0]?.reason, WALLET_UNCHANGED);
    assert.equal(portfolio.positions.length, 0);
    assert.equal(portfolio.cashSol, 10);
  });
});

function heldBook() {
  const portfolio = emptyPortfolio(10, 1);
  portfolio.positions.push({
    mint: MINT,
    symbol: 'CLEAN',
    decimals: 6,
    tokenRaw: '5000000',
    tokenUi: 5,
    entryPriceUsd: 0.001,
    entrySol: 0.25,
    openedAt: 1,
    highWaterPriceUsd: 0.001,
    stopLossPct: 15,
    trailingStopPct: 12,
    priceMisses: 0,
  });
  return portfolio;
}

function isBundle(body: unknown): body is { method: 'sendBundle'; params: string[][] } {
  if (!body || typeof body !== 'object') return false;
  const record = body as { method?: unknown; params?: unknown };
  return record.method === 'sendBundle' && Array.isArray(record.params);
}

function approval(): RiskDecision {
  const now = Date.now();
  return {
    agent: 'risk',
    approved: true,
    mint: MINT,
    symbol: 'CLEAN',
    decisionId: `dec-${now}-${Math.random()}`,
    reasons: ['test'],
    issuedAt: now,
    expiresAt: now + 20_000,
    order: {
      mint: MINT,
      symbol: 'CLEAN',
      side: 'buy',
      sizeSol: 0.25,
      referencePriceUsd: 0.001,
      maxSlippageBps: 100,
      stopLossPct: 15,
      trailingStopPct: 12,
      score: 80,
      decimals: 6,
      tokenRaw: null,
    },
  };
}

function context() {
  const control = new ControlPlane(mkdtempSync(path.join(tmpdir(), 'kill-')));
  return { now: Date.now(), solPriceUsd: 150, liquidityUsd: 80_000, control, purpose: 'entry' as const };
}

function tempPortfolio(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), 'wallet-')), 'portfolio.json');
}

function pendingBuy(outAmount: string): PendingConfirmation {
  return {
    decisionId: `dec-buy-${outAmount}`,
    signature: `sig-buy-${outAmount}`,
    mint: MINT,
    symbol: 'CLEAN',
    side: 'buy',
    submittedAt: 1,
    sizeSol: 0.25,
    decimals: 6,
    tokenRaw: null,
    outAmount,
    referencePriceUsd: 0.001,
    stopLossPct: 15,
    trailingStopPct: 12,
    score: 80,
  };
}

function pendingSell(outAmount: string): PendingConfirmation {
  return { ...pendingBuy(outAmount), decisionId: `dec-sell-${outAmount}`, signature: `sig-sell-${outAmount}`, side: 'sell', tokenRaw: '5000000' };
}

function confirmedChain() {
  return {
    async sendRawTransaction() {
      return 'unused';
    },
    async signatureState(): Promise<'confirmed'> {
      return 'confirmed';
    },
  };
}

async function desk(options: {
  submitVia: 'rpc' | 'jito';
  tipLamports?: number;
  bookWalletDelta?: boolean;
  tokenBalance?: (owner: string, mint: string) => Promise<string | undefined>;
  bundleError?: string;
}) {
  const signer = Keypair.generate();
  const file = tempPortfolio();
  const config = loadConfig(path.resolve('config/fixture.json'));
  config.execution = {
    ...config.execution,
    signingMode: 'session-key',
    confirmTimeoutMs: 40,
    confirmPollMs: 10,
    publicKey: signer.publicKey.toBase58(),
    submitVia: options.submitVia,
    jitoTipLamports: options.tipLamports ?? 0,
    bookWalletDelta: options.bookWalletDelta ?? false,
  };
  const portfolio = emptyPortfolio(10, Date.now());
  let sends = 0;
  const posts: unknown[] = [];
  const chain = {
    async sendRawTransaction() {
      sends += 1;
      return 'rpc-sig';
    },
    async signatureState(): Promise<'confirmed'> {
      return 'confirmed';
    },
    tokenBalance: options.tokenBalance,
  };
  const http = {
    async getJson() {
      return { outAmount: '1000000' };
    },
    async postJson(_url: string, body: unknown) {
      posts.push(body);
      if (isBundle(body)) {
        if (options.bundleError) throw new Error(options.bundleError);
        return { jsonrpc: '2.0', id: 1, result: 'bundle-id-test' };
      }
      return { swapTransaction: unsigned(signer) };
    },
  };
  const executor = new LiveExecutor({
    config,
    http,
    chain,
    signer,
    portfolio,
    portfolioPath: file,
    now: () => Date.now(),
  });
  return { executor, portfolio, signer, sends: () => sends, posts };
}

function unsigned(payer: Keypair): string {
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: '11111111111111111111111111111111',
    instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports: 0 })],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString('base64');
}
