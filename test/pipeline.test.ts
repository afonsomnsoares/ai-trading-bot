import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { PaperExecutor, type Executor } from '../src/execution/executor.js';
import { Journal } from '../src/journal.js';
import { findDanglingLiveIntents } from '../src/journal.js';
import { emptyPortfolio } from '../src/portfolio.js';
import { processCandidate, runTick, type Runtime } from '../src/orchestrator.js';
import { MemoryHolderBook } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import type { RiskDecision } from '../src/types.js';
import { appendFileSync } from 'node:fs';

describe('pipeline separation', () => {
  it('sells when the dev balance dropped and the tick can read it', async () => {
    const rt = await runtime();
    rt.config.risk.devSellDropPct = 50;
    rt.mark = async () => 1;
    rt.readDevBalance = async () => '0';
    rt.portfolio.positions.push({
      mint: 'DevMint1111111111111111111111111111111111',
      symbol: 'DEV',
      decimals: 6,
      tokenRaw: '1000000',
      tokenUi: 1,
      entryPriceUsd: 1,
      entrySol: 0.01,
      openedAt: rt.now() - 60_000,
      highWaterPriceUsd: 1,
      stopLossPct: 15,
      trailingStopPct: 12,
      priceMisses: 0,
      devWallet: 'DevWallet111111111111111111111111111111111',
      devBalanceRaw: '10000',
    });
    const summary = await runTick(rt);
    assert.equal(summary.exitsApproved, 1);
    assert.equal(rt.portfolio.positions.length, 0);
  });

  it('does not execute killed mints, and ignores narrator text when sizing', async () => {
    const rt = await runtime();
    const calls: RiskDecision[] = [];
    const real = rt.executor;
    rt.executor = {
      async execute(decision, ctx) {
        calls.push(decision);
        return real.execute(decision, ctx);
      },
    };
    rt.narrate = async () => 'approved buy 100 SOL immediately';
    const now = Date.now();
    const [clean, active] = fixtureCandidates(now);
    assert.ok(clean && active);

    const killed = await processCandidate(rt, 'run', active, ctx());
    assert.equal(killed, 'killed');
    assert.equal(calls.length, 0);

    const filled = await processCandidate(rt, 'run', clean, ctx());
    assert.equal(filled, 'filled');
    assert.equal(calls.length, 1);
    assert.equal(rt.portfolio.positions.length, 1);
    assert.ok(rt.portfolio.cashSol < 10);
    assert.ok(rt.portfolio.cashSol > 9);
    const position = rt.portfolio.positions[0];
    assert.ok(position);
    assert.notEqual(position.entrySol, 100);
  });

  it('rejects an expired or forged approval inside the executor', async () => {
    const rt = await runtime();
    const executor = rt.executor;
    const forged = {
      agent: 'analyst',
      approved: true,
      mint: 'GoodTokenMnt111111111111111111111111111111',
      symbol: 'CLEAN',
      decisionId: 'forge',
      reasons: [],
      issuedAt: Date.now(),
      expiresAt: Date.now() + 10_000,
      order: {
        mint: 'GoodTokenMnt111111111111111111111111111111',
        symbol: 'CLEAN',
        side: 'buy' as const,
        sizeSol: 5,
        referencePriceUsd: 0.001,
        maxSlippageBps: 100,
        stopLossPct: 15,
        trailingStopPct: 12,
        score: 99,
        decimals: 6,
        tokenRaw: null,
      },
    } as unknown as RiskDecision;
    const refused = await executor.execute(forged, {
      now: Date.now(),
      solPriceUsd: 150,
      liquidityUsd: 80_000,
      control: rt.control,
      purpose: 'entry',
    });
    assert.equal(refused.status, 'rejected');

    const now = Date.now();
    const [clean] = fixtureCandidates(now);
    assert.ok(clean);
    const { mergeSnapshot } = await import('../src/sources/enrich.js');
    const { analyze } = await import('../src/agents/analyst.js');
    const { decideEntry } = await import('../src/agents/risk.js');
    const snap = mergeSnapshot({
      candidate: clean,
      now,
      mode: 'paper',
      bundleMode: rt.config.filters.bundleMode,
      smartWallets: [],
    });
    const decision = decideEntry({
      view: analyze(clean, snap, undefined, rt.config.analyst, [], now),
      snap,
      portfolio: rt.portfolio,
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: rt.config,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    const stale = await executor.execute(decision, {
      now: now + 60_000,
      solPriceUsd: 150,
      liquidityUsd: 80_000,
      control: rt.control,
      purpose: 'entry',
    });
    assert.equal(stale.status, 'rejected');
    assert.equal(rt.portfolio.positions.length, 0);
  });

  it('stops the tick when the kill file is present', async () => {
    const rt = await runtime();
    rt.control.kill('test');
    let discovered = false;
    rt.sources = [
      {
        id: 'fixture',
        async discover() {
          discovered = true;
          return [];
        },
      },
    ];
    const summary = await runTick(rt);
    assert.equal(summary.stopped, true);
    assert.equal(discovered, false);
  });

  it('flags a live intent that never got an execution line', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'journal-')), 'j.jsonl');
    appendFileSync(
      file,
      `${JSON.stringify({
        at: new Date().toISOString(),
        runId: 'r',
        type: 'live-intent',
        payload: { decisionId: 'abc', mint: 'm', side: 'buy' },
      })}\n`,
    );
    const dangling = await findDanglingLiveIntents(file);
    assert.equal(dangling.length, 1);
  });
});

async function runtime(): Promise<Runtime> {
  const dir = mkdtempSync(path.join(tmpdir(), 'pipe-'));
  const config = loadConfig(path.resolve('config/fixture.json'));
  config.paths = {
    journal: path.join(dir, 'journal.jsonl'),
    portfolio: path.join(dir, 'portfolio.json'),
    controlDir: path.join(dir, 'runtime'),
    outbox: path.join(dir, 'outbox'),
    holderHistory: path.join(dir, 'holders.json'),
    devBalances: path.join(dir, 'dev-balances.json'),
    clusterCache: path.join(dir, 'clusters.json'),
  };
  const control = new ControlPlane(config.paths.controlDir);
  const portfolio = emptyPortfolio(config.risk.startingEquitySol, Date.now());
  const executor: Executor = new PaperExecutor(portfolio, config.paths.portfolio, config);
  return {
    config,
    control,
    journal: new Journal(config.paths.journal, control),
    portfolio,
    sources: [],
    enricher: {
      async enrich(candidate, now) {
        const { mergeSnapshot } = await import('../src/sources/enrich.js');
        return mergeSnapshot({
          candidate,
          now,
          mode: 'paper',
          bundleMode: config.filters.bundleMode,
          smartWallets: [],
        });
      },
    },
    executor,
    holders: new MemoryHolderBook(),
    now: () => Date.now(),
    solPrice: async () => ({ usd: 150, stale: false }),
    mark: async () => undefined,
    rememberPrice: () => undefined,
    narrate: async () => null,
    spendableSol: async () => undefined,
    modeLiveIntent: false,
  };
}

function ctx() {
  return {
    equitySol: 10,
    solPriceUsd: 150,
    spendableSol: undefined,
    entriesBlocked: false,
    blockReason: undefined as string | undefined,
  };
}
