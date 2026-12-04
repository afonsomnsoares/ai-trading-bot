import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { interpretSignatureStatus } from '../src/execution/confirm.js';
import { LiveExecutor, reconcileConfirmations } from '../src/execution/executor.js';
import { emptyPortfolio } from '../src/portfolio.js';
import type { RiskDecision } from '../src/types.js';

const MINT = 'GoodTokenMnt111111111111111111111111111111';

describe('live confirmation', () => {
  it('reads confirmed, failed, and missing signature statuses', () => {
    assert.equal(interpretSignatureStatus(null), 'pending');
    assert.equal(interpretSignatureStatus({ err: null, confirmationStatus: 'processed' }), 'pending');
    assert.equal(interpretSignatureStatus({ err: null, confirmationStatus: 'confirmed' }), 'confirmed');
    assert.equal(interpretSignatureStatus({ err: { InstructionError: [0, 'x'] }, confirmationStatus: 'confirmed' }), 'failed');
  });

  it('updates the book only after the signature confirms', async () => {
    const { executor, portfolio } = await desk('confirmed');
    const result = await executor.execute(approval(), context());
    assert.equal(result.status, 'filled');
    assert.equal(portfolio.positions.length, 1);
    assert.equal(portfolio.pendingConfirmations.length, 0);
    assert.ok(portfolio.cashSol < 10);
  });

  it('leaves a timed-out broadcast pending and can recover it later', async () => {
    const { executor, portfolio, chain, file } = await desk('pending');
    const result = await executor.execute(approval(), context());
    assert.equal(result.status, 'confirming');
    assert.equal(portfolio.positions.length, 0);
    assert.equal(portfolio.cashSol, 10);
    assert.equal(portfolio.pendingConfirmations.length, 1);

    chain.state = 'confirmed';
    const settled = await reconcileConfirmations(portfolio, chain, file, Date.now());
    assert.equal(settled[0]?.status, 'filled');
    assert.equal(portfolio.positions.length, 1);
    assert.equal(portfolio.pendingConfirmations.length, 0);
  });

  it('does not book a rejected transaction', async () => {
    const { executor, portfolio } = await desk('failed');
    const result = await executor.execute(approval(), context());
    assert.equal(result.status, 'failed');
    assert.equal(portfolio.positions.length, 0);
    assert.equal(portfolio.cashSol, 10);
  });
});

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

async function desk(first: 'confirmed' | 'failed' | 'pending') {
  const signer = Keypair.generate();
  const dir = mkdtempSync(path.join(tmpdir(), 'live-'));
  const file = path.join(dir, 'portfolio.json');
  const config = loadConfig(path.resolve('config/fixture.json'));
  config.execution = {
    ...config.execution,
    signingMode: 'session-key',
    confirmTimeoutMs: 40,
    confirmPollMs: 10,
    publicKey: signer.publicKey.toBase58(),
  };
  const portfolio = emptyPortfolio(10, Date.now());
  const chain = {
    state: first as 'confirmed' | 'failed' | 'pending',
    async sendRawTransaction() {
      return 'sig1111111111111111111111111111111111111111111111111111111111111111';
    },
    async signatureState() {
      return this.state;
    },
  };
  const http = {
    async getJson() {
      return { outAmount: '1000000' };
    },
    async postJson() {
      return { swapTransaction: unsigned(signer) };
    },
  };
  const executor = new LiveExecutor({ config, http, chain, signer, portfolio, portfolioPath: file, now: () => Date.now() });
  return { executor, portfolio, chain, file };
}

function unsigned(payer: Keypair): string {
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: '11111111111111111111111111111111',
    instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports: 0 })],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString('base64');
}
