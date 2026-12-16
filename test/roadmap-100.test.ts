import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { challenge } from '../src/agents/challenger.js';
import { applyFilters } from '../src/agents/filter.js';
import { planExit } from '../src/agents/exitPlanner.js';
import { decideEntry, decideExits, effectiveDailyLossLimit } from '../src/agents/risk.js';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { applyConfirmedFill, failedConfirmation, PARTIAL_BUY_BOOKED } from '../src/execution/confirm.js';
import { PaperExecutor } from '../src/execution/executor.js';
import { Journal } from '../src/journal.js';
import { processCandidate, runTick, type Runtime } from '../src/orchestrator.js';
import { emptyPortfolio, rollDay } from '../src/portfolio.js';
import { honeypotFromRoundTrip } from '../src/sources/honeypot.js';
import { MemoryHolderBook, mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import { detectRotation, narrativeFromPosts, narrativeWatch } from '../src/sources/narrative.js';
import { bundleRpcCost, ClusterMemory, loadClusterBook, saveClusterBook, scoreOwnershipCluster } from '../src/sources/ownership.js';
import { geckoUsdPrice, PriceBook } from '../src/sources/prices.js';
import { TtlCache } from '../src/sources/rpcPool.js';
import { searchMintNarrative } from '../src/sources/xSearch.js';
import { trackRecordCsv, trackRecordFromJournal } from '../src/trackRecord.js';
import type { SocialPost } from '../src/sources/xSearch.js';
import type { PendingConfirmation, Position } from '../src/types.js';

const config = loadConfig(path.resolve('config/fixture.json'));

describe('ownership clusters', () => {
  it('flags 8 to 15 wallets that share a funder and not a fee payer', () => {
    const traces = Array.from({ length: 10 }, (_, index) => ({
      wallet: `Wallet${index}`,
      slot: 100 + index,
      feePayer: `Payer${index}`,
      fundedBy: 'CommonFunder',
    }));
    const cluster = scoreOwnershipCluster(traces, 120);
    assert.ok(cluster);
    assert.equal(cluster.wallets.length, 10);
    assert.equal(cluster.suspicious, true);
    assert.ok(cluster.score >= 60);
    assert.match(cluster.reason, /cluster score \d+/);
    assert.match(cluster.reason, /Not proof of common ownership/);
  });

  it('does not treat unlinked wallets, or a shared fee payer alone, as that find', () => {
    const unlinked = scoreOwnershipCluster(
      Array.from({ length: 6 }, (_, index) => ({ wallet: `Solo${index}`, slot: 10 + index * 20 })),
      120,
    );
    assert.ok(unlinked);
    assert.equal(unlinked.suspicious, false);
    assert.equal(unlinked.score, 0);
    assert.match(unlinked.reason, /did not link/);

    const samePayer = scoreOwnershipCluster(
      Array.from({ length: 10 }, (_, index) => ({
        wallet: `Wallet${index}`,
        slot: 100 + index,
        feePayer: 'OnePayer',
      })),
      120,
    );
    assert.ok(samePayer);
    assert.ok(samePayer.score <= 45);
    assert.equal(samePayer.suspicious, false);
  });

  it('kills in strict mode when the cluster score crosses the line and the raw bundle percent does not', () => {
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
    snap.bundlePct = 5;
    snap.clusterScore = 55;
    snap.clusterEvidence = 'cluster score 55: 10 wallets linked by a common funding source. Not proof of common ownership.';
    const open = applyFilters(clean, snap, config.filters);
    assert.equal(open.decision, 'pass');
    assert.ok(open.observations.some((note) => /cluster score 55/.test(note)));

    snap.clusterScore = 75;
    snap.clusterEvidence = 'cluster score 75: 10 wallets linked by a common funding source. Not proof of common ownership.';
    const strict = applyFilters(clean, snap, { ...config.filters, bundleStrict: true, bundleStrictScore: 70 });
    assert.equal(strict.decision, 'kill');
    assert.equal(strict.failures.some((failure) => failure.rule === 'bundle_cluster'), true);

    const unknown = { ...snap, clusterScore: undefined, clusterEvidence: undefined };
    const closed = applyFilters(clean, unknown, { ...config.filters, bundleStrict: true });
    assert.equal(closed.failures.some((failure) => failure.reason.includes('cluster score unknown')), true);
  });

  it('keeps the higher cluster score and stays inside the RPC budget', async () => {
    assert.equal(bundleRpcCost(24, 16, 0), 2);
    assert.equal(bundleRpcCost(40, 24, 8), 18);
    const memory = new ClusterMemory();
    const now = 1_700_000_000_000;
    memory.remember('mint', { score: 80, wallets: ['a'], sample: 10, sharePct: 10, suspicious: true, reason: 'high' }, now);
    memory.remember('mint', { score: 40, wallets: ['a'], sample: 10, sharePct: 10, suspicious: false, reason: 'low' }, now + 1);
    assert.equal(memory.get('mint', now + 2, 60_000)?.score, 80);
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'clusters-')), 'clusters.json');
    await saveClusterBook(file, memory);
    const loaded = await loadClusterBook(file);
    assert.equal(loaded.get('mint', now + 2, 60_000)?.score, 80);
  });
});

describe('honeypot and narrative', () => {
  it('treats a round trip that returns less than half as a trap', () => {
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10000000', soldRaw: '10000000' }), 'clean');
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10000000', soldRaw: '4000000' }), 'trap');
  });

  it('separates a copied shill from older varied posts', () => {
    const shill = narrativeFromPosts(
      Array.from({ length: 20 }, () => ({
        text: 'buy this now',
        accountAgeDays: 1,
        followers: 20,
        likes: 0,
        reposts: 0,
      })),
    );
    assert.ok(shill);
    assert.equal(shill.label, 'shill');
    assert.ok(shill.score < 25);
    assert.match(shill.note, /new accounts 100%/);
    assert.ok((shill.breakdown.duplicateClusters ?? 0) >= 1);

    const organic = narrativeFromPosts([
      post('the dog coin chart is odd', 400, 100),
      post('holders look spread out today', 200, 100),
      post('volume picked up after the pool', 90, 100),
      post('not the same text as the others', 60, 100),
      post('older accounts are still talking', 30, 100),
    ]);
    assert.ok(organic);
    assert.equal(organic.label, 'organic');
    assert.ok(organic.score >= 70);
    assert.equal(narrativeFromPosts([post('only one', 10, 1), post('only two', 10, 1)]), undefined);
  });

  it('watches a theme without a mint and treats an X failure as no posts', async () => {
    const watch = narrativeWatch([
      { symbol: 'A', theme: 'animal coins' },
      { symbol: 'B', theme: 'animal coins' },
      { symbol: 'C', theme: 'animal coins' },
    ]);
    assert.match(watch?.note ?? '', /not a buy/);
    const rotation = detectRotation(['animal coins'], ['politics']);
    assert.match(rotation?.note ?? '', /not a buy/);
    const posts = await searchMintNarrative(
      {
        async getJson() {
          throw new Error('x down');
        },
        async postJson() {
          throw new Error('x down');
        },
      },
      'token',
      { mint: 'Mint111', symbol: 'DOG', name: 'Dog Coin' },
      () => Date.now() + 120_000,
    );
    assert.deepEqual(posts, []);
  });
});

describe('challenger and exit planner', () => {
  it('can only clear, reduce, or kill, and a kill beats a score the analyst would pass', async () => {
    const now = Date.now();
    const clean = fixtureCandidates(now)[0];
    assert.ok(clean);
    const snap = mergeSnapshot({
      candidate: clean,
      now,
      mode: 'paper',
      bundleMode: config.filters.bundleMode,
      smartWallets: [],
    });
    const view = {
      agent: 'analyst' as const,
      mint: clean.mint,
      symbol: clean.symbol,
      score: 82,
      factors: [],
    };
    const clear = challenge(view, snap, { minLiquidityUsd: 15_000, maxTop10HolderPct: 30 });
    assert.equal(clear.action, 'clear');
    assert.equal(Object.hasOwn(clear, 'approved'), false);
    assert.ok(clear.score <= clear.analystScore);

    snap.liquidityUsd = 16_000;
    snap.top10HolderPct = 28;
    snap.narrativeLabel = 'shill';
    const killed = challenge(view, snap, { minLiquidityUsd: 15_000, maxTop10HolderPct: 30 });
    assert.equal(killed.action, 'kill');
    assert.equal(Object.hasOwn(killed, 'approved'), false);
    assert.ok(killed.score <= view.score);

    const rt = await runtime();
    rt.enricher = {
      async enrich(candidate, at) {
        const merged = mergeSnapshot({
          candidate,
          now: at,
          mode: 'paper',
          bundleMode: config.filters.bundleMode,
          smartWallets: [],
        });
        merged.clusterScore = 60;
        merged.clusterEvidence = 'cluster score 60: linked wallets. Not proof of common ownership.';
        return merged;
      },
    };
    await processCandidate(rt, 'run', clean, ctx());
    const lines = await journalLines(rt.config.paths.journal);
    const analyst = lines.find((line) => line.type === 'analyst');
    const row = lines.find((line) => line.type === 'challenger');
    assert.ok(analyst && typeof analyst.payload.score === 'number' && analyst.payload.score >= config.analyst.minScore);
    assert.equal(row?.payload.action, 'reduce');
    assert.equal(Object.hasOwn(row?.payload ?? {}, 'approved'), false);
    assert.ok(Number(row?.payload.score) < Number(analyst?.payload.score));
    assert.match(JSON.stringify(lines.find((line) => line.type === 'debate')?.payload), /cluster score 60/);
  });

  it('proposes a tighter trail and a partial take-profit only when the planner is on', () => {
    const now = 1_700_000_000_000;
    const position = held();
    const planned = planExit(position, 1.5, config);
    assert.ok(planned);
    assert.equal(planned.trailingStopPct, 8);
    assert.equal(planned.takeProfitSellPct, 25);
    assert.ok(planned.trailingStopPct <= position.trailingStopPct);

    const book = emptyPortfolio(10, now);
    book.positions.push(position);
    const quiet = decideExits({
      portfolio: book,
      marks: new Map([[position.mint, 1.5]]),
      solPriceUsd: 150,
      config,
      now,
    });
    assert.equal(quiet.length, 0);
    const live = decideExits({
      portfolio: book,
      marks: new Map([[position.mint, 1.5]]),
      solPriceUsd: 150,
      config: { ...config, risk: { ...config.risk, exitPlanner: true } },
      now,
    });
    const plannedExit = live[0];
    assert.ok(plannedExit?.approved);
    if (plannedExit?.approved) assert.equal(plannedExit.order.exitKind, 'take-profit');
  });
});

describe('live limited, research, and exports', () => {
  it('caps size and the daily loss, and stops after the trade count', () => {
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
    const limited = {
      ...config,
      mode: 'live' as const,
      execution: {
        ...config.execution,
        liveLimited: { enabled: true, maxTradeSol: 0.05, dailyLossLimitSol: 0.15, maxTradesPerDay: 3 },
      },
    };
    assert.equal(effectiveDailyLossLimit(limited), 0.15);
    assert.equal(effectiveDailyLossLimit(config), config.risk.dailyLossLimitSol);
    const view = {
      agent: 'analyst' as const,
      mint: clean.mint,
      symbol: clean.symbol,
      score: 90,
      factors: [],
    };
    const book = emptyPortfolio(10, now);
    const bought = decideEntry({
      view,
      snap,
      portfolio: book,
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: limited,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(bought.approved, true);
    if (bought.approved) assert.equal(bought.order.sizeSol, 0.05);

    book.liveEntriesToday = 3;
    const capped = decideEntry({
      view,
      snap,
      portfolio: book,
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: limited,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(capped.approved, false);
    if (!capped.approved) assert.match(capped.reasons.join(' '), /live limited/);

    const losing = emptyPortfolio(10, now);
    losing.cashSol = 9.8;
    losing.dayStartEquitySol = 10;
    const stopped = decideEntry({
      view,
      snap,
      portfolio: losing,
      equitySol: 9.8,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: limited,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(stopped.approved, false);
    const paper = decideEntry({
      view,
      snap,
      portfolio: losing,
      equitySol: 9.8,
      solPriceUsd: 150,
      spendableSol: undefined,
      config,
      now,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(paper.approved, true);
  });

  it('records balance deviation, alerts past the threshold, and leaves a timeout unbooked', async () => {
    const now = 1_700_000_000_000;
    const state = emptyPortfolio(10, now);
    const pending = confirmation();
    const filled = applyConfirmedFill(state, pending, now, { tokenRaw: '500', partial: true });
    assert.equal(filled.reason, PARTIAL_BUY_BOOKED);
    assert.equal(filled.balanceDeviationPct, 50);
    assert.equal(state.liveEntriesToday, 1);
    rollDay(state, 10, now + 86_400_000 * 2);
    assert.equal(state.liveEntriesToday, 0);

    const timedOut = failedConfirmation(pending, 'confirmation timed out');
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.balanceDeviationPct, undefined);

    const rt = await runtime();
    rt.reconcile = async () => [
      {
        agent: 'executor',
        decisionId: 'd1',
        mint: 'Mint',
        status: 'filled',
        reason: 'WALLET_BOOKED',
        signature: 'sig',
        balanceDeviationPct: 40,
      },
    ];
    const loud = await runTick(rt);
    assert.ok(loud.notes.some((note) => note.includes('balance deviation 40%')));

    const quiet = await runtime();
    quiet.reconcile = async () => [
      {
        agent: 'executor',
        decisionId: 'd2',
        mint: 'Mint',
        status: 'filled',
        reason: 'WALLET_BOOKED',
        signature: 'sig2',
        balanceDeviationPct: 10,
      },
    ];
    const soft = await runTick(quiet);
    assert.equal(soft.notes.some((note) => note.includes('balance deviation')), false);
  });

  it('journals a shadow line and refuses a paper fill on the research profile', async () => {
    const now = Date.now();
    const clean = fixtureCandidates(now)[0];
    assert.ok(clean);
    const shadow = await runtime();
    shadow.config.execution.shadow = true;
    const filled = await processCandidate(shadow, 'run', clean, ctx());
    assert.equal(filled, 'filled');
    const shadowLines = await journalLines(shadow.config.paths.journal);
    const shadowLine = shadowLines.find((line) => line.type === 'shadow');
    assert.match(String(shadowLine?.payload.note), /Nothing was broadcast/);
    assert.equal(typeof shadowLine?.payload.paperSol, 'number');

    const research = await runtime();
    research.config.filters.profile = 'research';
    const observed = await processCandidate(research, 'run', clean, ctx());
    assert.equal(observed, 'scored');
    assert.equal(research.portfolio.positions.length, 0);
    const lines = await journalLines(research.config.paths.journal);
    assert.match(String(lines.find((line) => line.type === 'execution')?.payload.reason), /observes only/);
  });

  it('exports only signed live fills and falls back to GeckoTerminal', async () => {
    const text = [
      JSON.stringify({
        at: 't1',
        type: 'execution',
        payload: { mint: 'M', symbol: 'A', signature: 'sig1', reason: 'buy', fill: { side: 'buy', sol: 0.05, execPriceUsd: 1 } },
      }),
      JSON.stringify({
        at: 't2',
        type: 'execution',
        payload: { mint: 'M', symbol: 'A', signature: 'sig2', reason: 'sell', fill: { side: 'sell', sol: 0.08, execPriceUsd: 1.2 } },
      }),
      JSON.stringify({
        at: 't3',
        type: 'execution',
        payload: { mint: 'P', status: 'filled', reason: 'paper', fill: { side: 'buy', sol: 0.2 } },
      }),
    ].join('\n');
    const rows = trackRecordFromJournal(text);
    assert.equal(rows.length, 2);
    assert.equal(rows[1]?.pnlSol, 0.03);
    assert.match(trackRecordCsv(rows), /sig1/);
    assert.doesNotMatch(trackRecordCsv(rows), /paper/);

    const http = {
      async getJson(url: string) {
        if (url.includes('geckoterminal')) {
          return { data: { attributes: { token_prices: { Mint: '0.42' } } } };
        }
        throw new Error('miss');
      },
      async postJson() {
        throw new Error('miss');
      },
    };
    assert.equal(geckoUsdPrice({ data: { attributes: { token_prices: { Mint: '0.42' } } } }, 'Mint'), 0.42);
    const priced = await new PriceBook(http, 'https://dex.example', 'https://price.example', 'https://api.geckoterminal.com/api/v2').mark(
      'Mint',
      0,
    );
    assert.equal(priced, 0.42);
    const missing = await new PriceBook(http, 'https://dex.example', 'https://price.example').mark('Mint', 0);
    assert.equal(missing, undefined);

    let clock = 0;
    const cache = new TtlCache<string>(60_000, () => clock);
    cache.set('known', 'kept');
    cache.set('unknown', 'short', 30_000);
    clock = 31_000;
    assert.equal(cache.get('unknown'), undefined);
    assert.equal(cache.get('known'), 'kept');
  });
});

function post(text: string, accountAgeDays: number, likes: number): SocialPost {
  return { text, accountAgeDays, followers: 1_000, likes, reposts: 0 };
}

function held(): Position {
  return {
    mint: 'GoodTokenMnt111111111111111111111111111111',
    symbol: 'CLEAN',
    decimals: 6,
    tokenRaw: '1000000',
    tokenUi: 1,
    entryPriceUsd: 1,
    entrySol: 0.2,
    openedAt: 1_700_000_000_000,
    highWaterPriceUsd: 1.5,
    stopLossPct: 15,
    trailingStopPct: 12,
    priceMisses: 0,
  };
}

function confirmation(): PendingConfirmation {
  return {
    decisionId: 'decision',
    signature: 'sig',
    mint: 'GoodTokenMnt111111111111111111111111111111',
    symbol: 'CLEAN',
    side: 'buy',
    submittedAt: 1_700_000_000_000,
    sizeSol: 0.05,
    decimals: 6,
    tokenRaw: null,
    outAmount: '1000',
    referencePriceUsd: 1,
    stopLossPct: 15,
    trailingStopPct: 12,
    score: 80,
  };
}

async function runtime(): Promise<Runtime> {
  const dir = mkdtempSync(path.join(tmpdir(), 'road-'));
  const local = loadConfig(path.resolve('config/fixture.json'));
  local.paths = {
    journal: path.join(dir, 'journal.jsonl'),
    portfolio: path.join(dir, 'portfolio.json'),
    controlDir: path.join(dir, 'runtime'),
    outbox: path.join(dir, 'outbox'),
    holderHistory: path.join(dir, 'holders.json'),
    devBalances: path.join(dir, 'dev-balances.json'),
    clusterCache: path.join(dir, 'clusters.json'),
  };
  const portfolio = emptyPortfolio(local.risk.startingEquitySol, Date.now());
  return {
    config: local,
    control: new ControlPlane(local.paths.controlDir),
    journal: new Journal(local.paths.journal, new ControlPlane(local.paths.controlDir)),
    portfolio,
    sources: [],
    enricher: {
      async enrich(candidate, now) {
        return mergeSnapshot({
          candidate,
          now,
          mode: 'paper',
          bundleMode: local.filters.bundleMode,
          smartWallets: [],
        });
      },
    },
    executor: new PaperExecutor(portfolio, local.paths.portfolio, local),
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

async function journalLines(file: string): Promise<Array<{ type?: string; payload: Record<string, unknown> }>> {
  const text = await readFile(file, 'utf8');
  return text
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { type?: string; payload: Record<string, unknown> });
}
