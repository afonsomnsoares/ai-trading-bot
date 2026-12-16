import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { PaperExecutor } from '../src/execution/executor.js';
import { Journal } from '../src/journal.js';
import { processCandidate, type Runtime } from '../src/orchestrator.js';
import { emptyPortfolio } from '../src/portfolio.js';
import { MemoryHolderBook, mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import { narrativeFromPosts, socialJournalPayload } from '../src/sources/narrative.js';
import {
  bundleRpcCost,
  ClusterMemory,
  clusterJournalPayload,
  scoreOwnershipCluster,
  type OwnershipCluster,
  type WalletTrace,
} from '../src/sources/ownership.js';
import type { SocialPost } from '../src/sources/xSearch.js';

const NOW = 1_700_000_000_000;

describe('cluster and narrative explanations', () => {
  it('names funding for one funder and does not call unlinked wallets suspicious', () => {
    const funded = scoreOwnershipCluster(fundedWallets(), 120);
    assert.ok(funded);
    assert.equal(funded.walletCount, 10);
    assert.equal(funded.sample, 10);
    assert.equal(funded.link, 'funding');
    assert.equal(funded.suspicious, true);
    assert.ok(funded.score >= 60);
    assert.match(funded.reason, new RegExp(`cluster score ${funded.score}`));
    assert.match(funded.reason, /common funding source/);
    assert.match(funded.reason, /Not proof of common ownership/);
    const ready = clusterJournalPayload('Mint', 'FUN', funded);
    assert.equal(ready.link, 'funding');
    assert.equal(ready.score, funded.score);
    assert.equal(ready.walletCount, 10);
    assert.equal(ready.sample, 10);

    const quiet = scoreOwnershipCluster(unlinkedWallets(), 120);
    assert.ok(quiet);
    assert.equal(quiet.suspicious, false);
    assert.equal(quiet.score, 0);
    assert.equal(quiet.link, 'none');
    assert.equal(quiet.walletCount, 0);
    assert.match(quiet.reason, /did not link/);

    const payer = scoreOwnershipCluster(samePayerWallets(), 120);
    assert.ok(payer);
    assert.ok(payer.score <= 45);
    assert.equal(payer.suspicious, false);
    assert.equal(payer.link, 'fee payer');
    assert.match(payer.reason, /shared fee payer/);
    assert.match(payer.reason, /Not proof of common ownership/);

    assert.equal(scoreOwnershipCluster(fundedWallets(), undefined), undefined);
    assert.equal(scoreOwnershipCluster(fundedWallets(), 3_600)?.link, 'funding');
    assert.equal(scoreOwnershipCluster(fundedWallets(), 3_601), undefined);
    assert.equal(scoreOwnershipCluster(fundedWallets().slice(0, 3), 120), undefined);
    assert.equal(bundleRpcCost(24, 0, 0), 1);
    assert.equal(bundleRpcCost(24, 1, 0), 2);
    assert.equal(bundleRpcCost(24, 1, 2), 6);
  });

  it('explains a copied shill, an organic thread, and a missing account age', () => {
    const shill = narrativeFromPosts(shillPosts());
    assert.ok(shill);
    assert.equal(shill.label, 'shill');
    assert.ok(shill.score < 25);
    assert.equal(Object.hasOwn(shill, 'approved'), false);
    assert.equal(shill.breakdown.posts, 20);
    assert.equal(shill.breakdown.newAccountShare, 1);
    assert.ok(shill.breakdown.duplicateClusters >= 1);
    assert.equal(shill.breakdown.averageAccountAgeDays, 1);
    assert.match(shill.note, /new accounts 100%/);
    assert.match(shill.note, /duplicate clusters/);
    assert.match(shill.note, /average account age 1 day/);

    const organic = narrativeFromPosts(organicPosts());
    assert.ok(organic);
    assert.equal(organic.label, 'organic');
    assert.ok(organic.score >= 70);
    assert.equal(organic.breakdown.posts, 5);
    assert.equal(organic.breakdown.newAccountShare, 0);
    assert.equal(organic.breakdown.duplicateClusters, 0);
    assert.equal(organic.breakdown.averageAccountAgeDays, 156);
    assert.match(organic.note, /average account age 156 days/);

    const ageless = narrativeFromPosts([
      { text: 'one thought about the chart' },
      { text: 'another different thought' },
      { text: 'a third wording entirely' },
    ]);
    assert.ok(ageless);
    assert.equal(ageless.breakdown.averageAccountAgeDays, null);
    assert.match(ageless.note, /average account age unknown/);

    const mixed = narrativeFromPosts(mixedPosts());
    assert.ok(mixed);
    assert.equal(mixed.label, 'mixed');
    assert.equal(mixed.breakdown.averageAccountAgeDays, 1);
    assert.equal(narrativeFromPosts([{ text: 'only one' }, { text: 'only two' }]), undefined);
  });
});

describe('journal lines', () => {
  it('records a funding cluster and a shill reading', async () => {
    const funded = scoreOwnershipCluster(fundedWallets(), 120);
    assert.ok(funded);
    const posts = shillPosts();
    const rt = runtime({ cluster: funded, posts });
    const [clean] = fixtureCandidates(NOW);
    assert.ok(clean);
    const outcome = await processCandidate(rt, 'run', clean, ctx());
    assert.equal(outcome, 'rejected');
    const lines = await journalLines(rt.config.paths.journal);
    const clusterLine = lines.find((line) => line.type === 'cluster');
    const socialLine = lines.find((line) => line.type === 'social');
    assert.ok(clusterLine);
    assert.deepEqual(clusterLine.payload, clusterJournalPayload(clean.mint, clean.symbol, funded));
    const reading = narrativeFromPosts(posts);
    assert.ok(reading);
    assert.equal(reading.label, 'shill');
    assert.ok(socialLine);
    assert.deepEqual(socialLine.payload, socialJournalPayload(clean.mint, clean.symbol, reading));
    assert.equal(Object.hasOwn(socialLine.payload as object, 'approved'), false);
    assert.equal(lines.some((line) => line.type === 'bundle-watch'), false);
    const challenged = lines.find((line) => line.type === 'challenger');
    assert.equal(Object.hasOwn(challenged?.payload ?? {}, 'approved'), false);
  });

  it('records an organic reading with the average account age', async () => {
    const posts = organicPosts();
    const rt = runtime({ posts });
    const [clean] = fixtureCandidates(NOW);
    assert.ok(clean);
    await processCandidate(rt, 'run', clean, ctx());
    const lines = await journalLines(rt.config.paths.journal);
    const reading = narrativeFromPosts(posts);
    assert.ok(reading);
    assert.equal(reading.label, 'organic');
    const socialLine = lines.find((line) => line.type === 'social');
    assert.ok(socialLine);
    assert.deepEqual(socialLine.payload, socialJournalPayload(clean.mint, clean.symbol, reading));
    assert.equal(lines.some((line) => line.type === 'cluster'), false);
  });

  it('records a mixed reading and skips social when fewer than 3 posts arrive', async () => {
    const posts = mixedPosts();
    const rt = runtime({ posts });
    const [clean] = fixtureCandidates(NOW);
    assert.ok(clean);
    await processCandidate(rt, 'run', clean, ctx());
    rt.searchX = async () => [{ text: 'only one' }, { text: 'only two' }];
    await processCandidate(rt, 'run', clean, ctx());
    const lines = await journalLines(rt.config.paths.journal);
    const social = lines.filter((line) => line.type === 'social');
    assert.equal(social.length, 1);
    const reading = narrativeFromPosts(posts);
    assert.ok(reading);
    assert.equal(reading.label, 'mixed');
    assert.deepEqual(social[0]?.payload, socialJournalPayload(clean.mint, clean.symbol, reading));
  });

  it('writes the cluster line when the filter kills and still writes bundle-watch', async () => {
    const funded = scoreOwnershipCluster(fundedWallets(), 120);
    assert.ok(funded);
    const killedRt = runtime({ cluster: funded });
    const bad = fixtureCandidates(NOW)[1];
    assert.ok(bad);
    const killed = await processCandidate(killedRt, 'run', bad, { ...ctx(), entriesBlocked: false, blockReason: undefined });
    assert.equal(killed, 'killed');
    const killedLines = await journalLines(killedRt.config.paths.journal);
    const clusterLine = killedLines.find((line) => line.type === 'cluster');
    assert.ok(clusterLine);
    assert.deepEqual(clusterLine.payload, clusterJournalPayload(bad.mint, bad.symbol, funded));
    assert.equal(killedLines.some((line) => line.type === 'execution'), false);
    assert.equal(killedLines.some((line) => line.type === 'risk'), false);
    const filterLine = killedLines.find((line) => line.type === 'filter');
    assert.equal((filterLine?.payload as { decision?: string } | undefined)?.decision, 'kill');

    const payer = scoreOwnershipCluster(samePayerWallets(), 120);
    assert.ok(payer);
    assert.ok(payer.score >= 40 && payer.score < 70);
    const watchRt = runtime({ cluster: payer });
    const [clean] = fixtureCandidates(NOW);
    assert.ok(clean);
    await processCandidate(watchRt, 'run', clean, ctx());
    const watchLines = await journalLines(watchRt.config.paths.journal);
    assert.deepEqual(
      watchLines.find((line) => line.type === 'cluster')?.payload,
      clusterJournalPayload(clean.mint, clean.symbol, payer),
    );
    const watch = watchLines.find((line) => line.type === 'bundle-watch');
    assert.ok(watch);
    const watchPayload = watch.payload as { mint?: string; score?: number; note?: string };
    assert.equal(watchPayload.mint, clean.mint);
    assert.equal(watchPayload.score, payer.score);
    assert.equal(typeof watchPayload.note, 'string');
  });
});

function fundedWallets(): WalletTrace[] {
  return Array.from({ length: 10 }, (_, index) => ({
    wallet: `Wallet${index}`,
    slot: 100 + index,
    feePayer: `Payer${index}`,
    fundedBy: 'CommonFunder',
  }));
}

function unlinkedWallets(): WalletTrace[] {
  return Array.from({ length: 6 }, (_, index) => ({
    wallet: `Solo${index}`,
    slot: 10 + index * 20,
  }));
}

function samePayerWallets(): WalletTrace[] {
  return Array.from({ length: 10 }, (_, index) => ({
    wallet: `Wallet${index}`,
    slot: 100 + index,
    feePayer: 'OnePayer',
  }));
}

function shillPosts(): SocialPost[] {
  return Array.from({ length: 20 }, () => ({ text: 'buy this now', accountAgeDays: 1 }));
}

function organicPosts(): SocialPost[] {
  return [
    { text: 'the dog coin chart is odd', accountAgeDays: 400, followers: 1_000, likes: 100, reposts: 0 },
    { text: 'holders look spread out today', accountAgeDays: 200, followers: 1_000, likes: 100, reposts: 0 },
    { text: 'volume picked up after the pool', accountAgeDays: 90, followers: 1_000, likes: 100, reposts: 0 },
    { text: 'not the same text as the others', accountAgeDays: 60, followers: 1_000, likes: 100, reposts: 0 },
    { text: 'older accounts are still talking', accountAgeDays: 30, followers: 1_000, likes: 100, reposts: 0 },
  ];
}

function mixedPosts(): SocialPost[] {
  return [
    { text: 'alpha note', accountAgeDays: 1 },
    { text: 'bravo note', accountAgeDays: 1 },
    { text: 'charlie note', accountAgeDays: 1 },
  ];
}

function ctx() {
  return {
    equitySol: 10,
    solPriceUsd: 150,
    spendableSol: undefined,
    entriesBlocked: true,
    blockReason: 'explainability test observes only',
  };
}

function runtime(input: { cluster?: OwnershipCluster; posts?: readonly SocialPost[] } = {}): Runtime {
  const dir = mkdtempSync(path.join(tmpdir(), 'explain-'));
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
  config.filters.bundleStrict = false;
  config.filters.bundleStrictScore = 70;
  config.filters.clusterCacheMs = 60_000;
  config.alerts.bundleWatch = true;
  if (input.posts) config.filters.socialSignals = 'score';
  const control = new ControlPlane(config.paths.controlDir);
  const portfolio = emptyPortfolio(config.risk.startingEquitySol, NOW);
  const book = new ClusterMemory();
  return {
    config,
    control,
    journal: new Journal(config.paths.journal, control),
    portfolio,
    sources: [],
    enricher: {
      clusters: book,
      async enrich(candidate, now) {
        const snap = mergeSnapshot({
          candidate,
          now,
          mode: 'paper',
          bundleMode: config.filters.bundleMode,
          smartWallets: [],
        });
        if (input.cluster) {
          snap.clusterScore = input.cluster.score;
          snap.clusterEvidence = input.cluster.reason;
          book.remember(candidate.mint, input.cluster, now);
        }
        return snap;
      },
    },
    executor: new PaperExecutor(portfolio, config.paths.portfolio, config),
    holders: new MemoryHolderBook(),
    now: () => NOW,
    solPrice: async () => ({ usd: 150, stale: false }),
    mark: async () => undefined,
    rememberPrice: () => undefined,
    narrate: async () => null,
    searchX: input.posts ? async () => input.posts ?? [] : undefined,
    spendableSol: async () => undefined,
    modeLiveIntent: false,
  };
}

async function journalLines(file: string): Promise<Array<{ type: string; payload: unknown }>> {
  const text = await readFile(file, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { type: string; payload: unknown });
}
