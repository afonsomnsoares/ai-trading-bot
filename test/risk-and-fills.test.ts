import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analyze } from '../src/agents/analyst.js';
import { decideEntry, decideExits } from '../src/agents/risk.js';
import { loadConfig } from '../src/config.js';
import { simulateFill } from '../src/execution/fills.js';
import { emptyPortfolio } from '../src/portfolio.js';
import { mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import type { Position } from '../src/types.js';

const config = loadConfig(path.resolve('config/fixture.json'));

describe('analyst and risk', () => {
  it('scores the clean fixture above the minimum and sizes inside the caps', () => {
    const now = 1_700_000_000_000;
    const clean = fixtureCandidates(now)[0];
    assert.ok(clean?.hint);
    const snap = mergeSnapshot({
      candidate: clean,
      now,
      mode: 'paper',
      bundleMode: config.filters.bundleMode,
      smartWallets: [],
    });
    const view = analyze(clean, snap, undefined, config.analyst, [], now);
    assert.ok(view.score >= config.analyst.minScore, `score ${view.score}`);
    const decision = decideEntry({
      view,
      snap,
      portfolio: emptyPortfolio(10, now),
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(decision.approved, true);
    if (decision.approved) {
      assert.equal(decision.order.sizeSol, 0.25);
      assert.equal(decision.order.side, 'buy');
      assert.ok(!('approved' in view));
    }
  });

  it('blocks a new buy after the daily loss limit and still approves a stop', () => {
    const now = 1_700_000_000_000;
    const clean = fixtureCandidates(now)[0];
    assert.ok(clean);
    const snap = mergeSnapshot({
      candidate: clean,
      now,
      mode: 'paper',
      bundleMode: config.filters.bundleMode,
      smartWallets: [],
    });
    const view = analyze(clean, snap, undefined, config.analyst, [], now);
    const book = emptyPortfolio(10, now);
    book.cashSol = 9.4;
    book.dayStartEquitySol = 10;
    const blocked = decideEntry({
      view,
      snap,
      portfolio: book,
      equitySol: 9.4,
      solPriceUsd: 150,
      spendableSol: undefined,
      config,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(blocked.approved, false);

    const position: Position = {
      mint: 'GoodTokenMnt111111111111111111111111111111',
      symbol: 'CLEAN',
      decimals: 6,
      tokenRaw: '1000000',
      tokenUi: 1,
      entryPriceUsd: 1,
      entrySol: 0.25,
      openedAt: now,
      highWaterPriceUsd: 1,
      stopLossPct: 15,
      trailingStopPct: 12,
      priceMisses: 0,
    };
    book.positions.push(position);
    const exits = decideExits({
      portfolio: book,
      marks: new Map([[position.mint, 0.8]]),
      solPriceUsd: 150,
      config,
      now,
    });
    assert.equal(exits.length, 1);
    assert.equal(exits[0]?.approved, true);
    if (exits[0]?.approved) assert.equal(exits[0].order.side, 'sell');
  });
});

describe('paper fills', () => {
  it('buys worse than spot and refuses an entry that blows through slippage', () => {
    const fill = simulateFill({
      side: 'buy',
      sizeSol: 0.25,
      tokenUi: 0,
      priceUsd: 0.001,
      liquidityUsd: 80_000,
      solPriceUsd: 150,
      feeBps: 30,
      priorityFeeSol: 0.0005,
      maxSlippageBps: 100,
      decimals: 6,
      purpose: 'entry',
    });
    assert.equal(fill.ok, true);
    if (fill.ok) assert.ok(fill.fill.execPriceUsd > 0.001);

    const rejected = simulateFill({
      side: 'buy',
      sizeSol: 1,
      tokenUi: 0,
      priceUsd: 0.001,
      liquidityUsd: 1_000,
      solPriceUsd: 150,
      feeBps: 30,
      priorityFeeSol: 0,
      maxSlippageBps: 100,
      decimals: 6,
      purpose: 'entry',
    });
    assert.equal(rejected.ok, false);
  });
});
