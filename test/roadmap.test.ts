import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analyze } from '../src/agents/analyst.js';
import { applyFilters } from '../src/agents/filter.js';
import { decideEntry, decideExits, flattenPositions, profilePositionCap } from '../src/agents/risk.js';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { reconcileConfirmations } from '../src/execution/executor.js';
import { simulateFill } from '../src/execution/fills.js';
import { emptyPortfolio } from '../src/portfolio.js';
import { SourceBreaker } from '../src/sources/breaker.js';
import { correlatedBundle, earlySlotBundle } from '../src/sources/bundle.js';
import { devSoldPct, MemoryDevBook } from '../src/sources/devWallet.js';
import { mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import { discoverAll } from '../src/sources/index.js';
import { buildDeskSnapshot } from '../src/deskView.js';
import type { PendingConfirmation, Position } from '../src/types.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';

const config = loadConfig(path.resolve('config/fixture.json'));
const NOW = 1_700_000_000_000;

describe('risk profiles', () => {
  it('keeps an open curve closed in conservative mode and opens it for early and late balanced', () => {
    const { candidate, snap } = passing();
    const open = { ...snap, lpBurnedOrLocked: undefined, lpEvidence: undefined, bondingProgressPct: 42, bondingComplete: false };
    const conservative = applyFilters(candidate, open, { ...config.filters, profile: 'conservative', curveEntry: 'deny' });
    assert.ok(conservative.failures.some((failure) => failure.rule === 'lp_burned_or_locked'));

    const early = applyFilters(candidate, { ...open, honeypot: 'clean' }, { ...config.filters, profile: 'early', curveEntry: 'deny' });
    assert.equal(early.decision, 'pass', JSON.stringify(early.failures));
    assert.ok(early.observations.some((note) => note.includes('early profile')));

    const earlyMissingQuote = applyFilters(candidate, open, { ...config.filters, profile: 'early' });
    assert.ok(earlyMissingQuote.failures.some((failure) => failure.rule === 'honeypot'));

    const balancedEarly = applyFilters(candidate, open, { ...config.filters, profile: 'balanced', balancedMinProgressPct: 70 });
    assert.ok(balancedEarly.failures.some((failure) => failure.rule === 'lp_burned_or_locked'));
    const balancedLate = applyFilters(candidate, { ...open, bondingProgressPct: 80 }, { ...config.filters, profile: 'balanced', balancedMinProgressPct: 70 });
    assert.equal(balancedLate.failures.some((failure) => failure.rule === 'lp_burned_or_locked'), false);
  });

  it('tightens the bundle cap and the position size for early, and sizes linearly when asked', () => {
    const { candidate, snap } = passing();
    const wide = { ...snap, bundlePct: 15 };
    const conservative = applyFilters(candidate, wide, { ...config.filters, profile: 'conservative' });
    assert.equal(conservative.failures.some((failure) => failure.rule === 'max_bundle_pct'), false);
    const early = applyFilters(candidate, wide, { ...config.filters, profile: 'early', honeypot: 'off' });
    assert.ok(early.failures.some((failure) => failure.rule === 'max_bundle_pct'));

    const view = analyze(candidate, snap, undefined, config.analyst, [], NOW);
    const earlyConfig = {
      ...config,
      filters: { ...config.filters, profile: 'early' as const },
    };
    const decision = decideEntry({
      view: { ...view, score: 100 },
      snap,
      portfolio: emptyPortfolio(10, NOW),
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: earlyConfig,
      now: NOW,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(decision.approved, true);
    if (decision.approved) assert.equal(decision.order.sizeSol, 0.1);

    const linear = {
      ...config,
      risk: { ...config.risk, scoreSizing: 'linear' as const },
    };
    assert.equal(profilePositionCap(linear, config.analyst.minScore), config.risk.minPositionSol);
    assert.equal(profilePositionCap(linear, 100), config.risk.maxPositionSol);
    const devConfig = { ...config, risk: { ...config.risk, maxSameDevSol: 0.05 } };
    const crowded = emptyPortfolio(10, NOW);
    crowded.positions.push(
      position({
        mint: 'OtherMint111111111111111111111111111111111',
        devWallet: 'DevWallet1111111111111111111111111111111111',
        entrySol: 0.04,
      }),
    );
    const rejected = decideEntry({
      view: { ...view, score: 90 },
      snap: { ...snap, devWallet: 'DevWallet1111111111111111111111111111111111' },
      portfolio: crowded,
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: devConfig,
      now: NOW,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(rejected.approved, false);
  });
});

describe('bundle clusters and dev sold', () => {
  it('flags wallets spread across two adjacent slots and does not flag a quiet old mint', () => {
    const points = [
      { slot: 10, signer: 'a' },
      { slot: 10, signer: 'b' },
      { slot: 10, signer: 'c' },
      { slot: 11, signer: 'd' },
      { slot: 11, signer: 'e' },
      { slot: 11, signer: 'f' },
      { slot: 20, signer: 'g' },
      { slot: 21, signer: 'h' },
    ];
    const hit = correlatedBundle(points, 600);
    assert.equal(hit?.count, 6);
    assert.equal(hit?.slot, 10);
    assert.equal(earlySlotBundle(points.map((point) => point.slot), 600), undefined);
    assert.equal(correlatedBundle(points, 4_000), undefined);
  });

  it('penalizes a known dev sale and kills only when the cap is enabled', () => {
    assert.equal(devSoldPct('100', '40'), 60);
    assert.equal(devSoldPct('100', '100'), 0);
    const book = new MemoryDevBook();
    assert.equal(book.observe('mint', 'dev', '1000', NOW), 0);
    assert.equal(book.observe('mint', 'dev', '400', NOW + 1_000), 60);
    const { candidate, snap } = passing();
    const sold = { ...snap, devSoldPct: 60 };
    const scored = analyze(candidate, sold, undefined, config.analyst, [], NOW);
    const clean = analyze(candidate, snap, undefined, config.analyst, [], NOW);
    assert.ok(clean.score - scored.score >= 6);
    assert.ok(scored.factors.some((factor) => factor.name === 'devSold' && factor.weight === 0));
    const watched = applyFilters(candidate, sold, { ...config.filters, devSoldKillPct: 50 });
    assert.ok(watched.failures.some((failure) => failure.rule === 'dev_sold'));
    const advisory = applyFilters(candidate, sold, { ...config.filters, devSoldKillPct: 0 });
    assert.equal(advisory.failures.some((failure) => failure.rule === 'dev_sold'), false);
  });
});

describe('kill policy, confirmations, and sources', () => {
  it('lets stops run after a kill when the policy says so, and flattens marked positions', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'desk-kill-'));
    try {
      const control = new ControlPlane(dir);
      control.kill('test');
      assert.equal(control.exitsBlocked('freeze'), true);
      assert.equal(control.exitsBlocked('stops'), false);
      assert.equal(control.exitsBlocked('flatten'), false);
      const book = emptyPortfolio(10, NOW);
      const held = position({});
      book.positions.push(held);
      const marks = new Map([[held.mint, 1.2]]);
      const exits = decideExits({ portfolio: book, marks, solPriceUsd: 150, config, now: NOW + 10_000 });
      assert.equal(exits.length, 0);
      const flat = flattenPositions({ portfolio: book, marks, solPriceUsd: 150, config, now: NOW });
      assert.equal(flat.length, 1);
      assert.equal(flat[0]?.approved, true);
      if (flat[0]?.approved) assert.equal(flat[0].order.exitKind, 'flatten');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('tightens the trail after a large gain and charges a thin pool more than a straight line', () => {
    const book = emptyPortfolio(10, NOW);
    const held = position({ entryPriceUsd: 1, highWaterPriceUsd: 1.4, tokenUi: 1, tokenRaw: '1000000' });
    book.positions.push(held);
    const loose = decideExits({
      portfolio: book,
      marks: new Map([[held.mint, 1.3]]),
      solPriceUsd: 150,
      config,
      now: NOW,
    });
    assert.equal(loose.length, 0);
    const tight = {
      ...config,
      risk: { ...config.risk, trailTightenAfterPct: 30, trailTightGivebackPct: 5 },
    };
    const fired = decideExits({
      portfolio: book,
      marks: new Map([[held.mint, 1.3]]),
      solPriceUsd: 150,
      config: tight,
      now: NOW,
    });
    assert.equal(fired.length, 1);

    const thick = simulateFill(fill(80_000));
    const thin = simulateFill(fill(2_000));
    assert.equal(thick.ok, true);
    assert.equal(thin.ok, true);
    if (thick.ok && thin.ok) assert.ok(thin.fill.impactBps > thick.fill.impactBps);
  });

  it('drops a pending signature after the give-up and opens a source circuit', async () => {
    const book = emptyPortfolio(10, NOW);
    const pending: PendingConfirmation = {
      decisionId: 'd1',
      signature: 'sig',
      mint: 'Mint111111111111111111111111111111111111111',
      symbol: 'WAIT',
      side: 'buy',
      submittedAt: NOW,
      sizeSol: 0.1,
      decimals: 6,
      tokenRaw: null,
      outAmount: '1',
      referencePriceUsd: 0.001,
      stopLossPct: 15,
      trailingStopPct: 12,
      score: 80,
    };
    book.pendingConfirmations.push(pending);
    const settled = await reconcileConfirmations(
      book,
      { signatureState: async () => 'pending', sendRawTransaction: async () => 'sig' },
      path.join(os.tmpdir(), `unused-portfolio-${NOW}.json`),
      NOW + 1_000,
      { pendingGiveUpMs: 500 },
    );
    assert.equal(settled[0]?.status, 'failed');
    assert.match(settled[0]?.reason ?? '', /timed out/);
    assert.equal(book.pendingConfirmations.length, 0);
    assert.equal(book.positions.length, 0);

    const breaker = new SourceBreaker(2, 10_000);
    const source = {
      id: 'pumpfun' as const,
      async discover() {
        throw new Error('down');
      },
    };
    await discoverAll([source], 1, breaker, 0);
    await discoverAll([source], 1, breaker, 0);
    const skipped = await discoverAll([source], 1, breaker, 1_000);
    assert.equal(skipped.errors[0]?.message, 'circuit open');
    assert.equal(skipped.timings[0]?.ok, false);
  });

  it('marks a source degraded after it keeps failing', () => {
    const now = Date.parse('2026-12-14T12:00:00.000Z');
    const journal = [
      JSON.stringify({
        at: '2026-12-14T11:56:00.000Z',
        type: 'scout',
        payload: { errors: [{ source: 'pumpfun', message: 'timeout' }] },
      }),
      JSON.stringify({
        at: '2026-12-14T11:59:00.000Z',
        type: 'scout',
        payload: { errors: [{ source: 'pumpfun', message: 'timeout' }], timings: [{ source: 'pumpfun', ms: 40, ok: false }] },
      }),
    ].join('\n');
    const snapshot = buildDeskSnapshot({
      mode: 'paper',
      control: 'running',
      portfolio: emptyPortfolio(10, now),
      journal,
      now,
      profile: 'conservative',
      sourceDegradedMs: 120_000,
    });
    const row = snapshot.sourceHealth.find((item) => item.source === 'pumpfun');
    assert.match(row?.detail ?? '', /Degraded for 4 min/);
    assert.equal(snapshot.profile, 'conservative');
  });
});

function passing(): { candidate: ReturnType<typeof fixtureCandidates>[number]; snap: ReturnType<typeof mergeSnapshot> } {
  const candidate = fixtureCandidates(NOW)[0];
  assert.ok(candidate);
  const snap = mergeSnapshot({
    candidate,
    now: NOW,
    mode: 'paper',
    bundleMode: config.filters.bundleMode,
    smartWallets: [],
  });
  return { candidate, snap };
}

function position(extra: Partial<Position>): Position {
  return {
    mint: 'GoodTokenMnt111111111111111111111111111111',
    symbol: 'CLEAN',
    decimals: 6,
    tokenRaw: '1000000',
    tokenUi: 1,
    entryPriceUsd: 1,
    entrySol: 0.25,
    openedAt: NOW,
    highWaterPriceUsd: 1,
    stopLossPct: 15,
    trailingStopPct: 12,
    priceMisses: 0,
    ...extra,
  };
}

function fill(liquidityUsd: number) {
  return {
    side: 'buy' as const,
    sizeSol: 0.25,
    tokenUi: 0,
    priceUsd: 0.001,
    liquidityUsd,
    solPriceUsd: 150,
    feeBps: 30,
    priorityFeeSol: 0,
    maxSlippageBps: 5_000,
    decimals: 6,
    purpose: 'entry' as const,
  };
}
