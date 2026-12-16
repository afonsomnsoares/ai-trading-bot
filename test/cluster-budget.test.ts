import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Keypair } from '@solana/web3.js';
import { applyFilters } from '../src/agents/filter.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import type { FlowPoint } from '../src/sources/bundle.js';
import { clusterReadAllowed, MemoryHolderBook, OnChainEnricher } from '../src/sources/enrich.js';
import { bundleRpcCost } from '../src/sources/ownership.js';
import type { RpcPool } from '../src/sources/rpcPool.js';
import type { TokenCandidate } from '../src/types.js';
import type { HttpClient } from '../src/net/http.js';

const config = loadConfig(path.resolve('config/fixture.json'));
const NOW = 1_700_000_000_000;

describe('cluster rpc budget', () => {
  it('default budget 0 still allows the cluster path', async () => {
    assert.equal(config.filters.clusterRpcBudget, 0);
    assert.equal(config.filters.bundleStrict, false);
    assert.equal(bundleRpcCost(config.filters.bundleSampleSize, config.filters.bundleParseSize, config.filters.bundleFundingLookups), 2);
    assert.equal(clusterReadAllowed(0, 2, 0), true);
    assert.equal(clusterReadAllowed(100, 2, 0), true);

    const enricher = new OnChainEnricher(config, 'paper', quietHttp(), flowRpc([]), new MemoryHolderBook());
    const first = await enricher.enrich(young(mintAddress()), NOW);
    const second = await enricher.enrich(young(mintAddress()), NOW);
    assert.equal(typeof first.clusterScore, 'number');
    assert.ok((first.clusterScore ?? 0) > 0);
    assert.equal(typeof second.clusterScore, 'number');
    assert.ok((second.clusterScore ?? 0) > 0);
  });

  it('budget 2 with cost 2 allows the first and skips the second', async () => {
    assert.equal(bundleRpcCost(24, 16, 0), 2);
    assert.equal(clusterReadAllowed(0, 2, 2), true);
    assert.equal(clusterReadAllowed(2, 2, 2), false);

    const fundingCalls: number[] = [];
    const enricher = new OnChainEnricher(
      withFilters({ clusterRpcBudget: 2, bundleSampleSize: 24, bundleParseSize: 16, bundleFundingLookups: 0 }),
      'paper',
      quietHttp(),
      flowRpc(fundingCalls),
      new MemoryHolderBook(),
    );
    const first = await enricher.enrich(young(mintAddress()), NOW);
    const second = await enricher.enrich(young(mintAddress()), NOW);
    assert.equal(typeof first.clusterScore, 'number');
    assert.ok((first.clusterScore ?? 0) > 0);
    assert.equal(second.clusterScore, undefined);
    assert.equal(second.clusterEvidence, undefined);
    assert.deepEqual(fundingCalls, []);
  });

  it('a skip does not invent a cluster score', async () => {
    assert.equal(bundleRpcCost(24, 16, 1), 4);
    assert.equal(clusterReadAllowed(0, 4, 2), false);

    const skippedCalls: number[] = [];
    const filters = withFilters({ clusterRpcBudget: 2, bundleSampleSize: 24, bundleParseSize: 16, bundleFundingLookups: 1 }).filters;
    const candidate = young(mintAddress());
    const snap = await new OnChainEnricher(
      withFilters({ clusterRpcBudget: 2, bundleSampleSize: 24, bundleParseSize: 16, bundleFundingLookups: 1 }),
      'paper',
      quietHttp(),
      flowRpc(skippedCalls),
      new MemoryHolderBook(),
    ).enrich(candidate, NOW);
    assert.equal(snap.clusterScore, undefined);
    assert.equal(snap.clusterEvidence, undefined);
    assert.equal(snap.bundlePct, 12);
    assert.deepEqual(skippedCalls, []);
    const verdict = applyFilters(candidate, snap, filters);
    assert.equal(
      verdict.decision,
      'pass',
      verdict.failures.map((failure) => `${failure.rule}: ${failure.reason}`).join('; '),
    );
    assert.equal(verdict.failures.some((failure) => failure.rule === 'bundle_cluster'), false);

    const allowedCalls: number[] = [];
    const allowed = await new OnChainEnricher(
      withFilters({ clusterRpcBudget: 0, bundleSampleSize: 24, bundleParseSize: 16, bundleFundingLookups: 1 }),
      'paper',
      quietHttp(),
      flowRpc(allowedCalls),
      new MemoryHolderBook(),
    ).enrich(young(mintAddress()), NOW);
    assert.deepEqual(allowedCalls, [1]);
    assert.equal(typeof allowed.clusterScore, 'number');
    assert.ok((allowed.clusterScore ?? 0) > 0);
  });
});

function withFilters(patch: Partial<AppConfig['filters']>): AppConfig {
  return { ...config, filters: { ...config.filters, ...patch } };
}

function mintAddress(): string {
  return Keypair.generate().publicKey.toBase58();
}

function young(mint: string): TokenCandidate {
  return {
    mint,
    symbol: 'BUD',
    name: 'Budget',
    source: 'dexscreener',
    liquidityUsd: 20_000,
    volume5mUsd: 5_000,
    createdAtMs: NOW - 600_000,
    lpBurnedOrLocked: true,
    lpEvidence: 'burned in the test',
    bundlePct: 12,
    bundleEvidence: 'source bundle',
  };
}

function linkedFlow(): FlowPoint[] {
  return Array.from({ length: 8 }, (_, index) => ({
    slot: 5_000 + index * 10,
    signer: `Wallet${index}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`.slice(0, 32),
    fundedBy: 'Funder11111111111111111111111111111111111',
  }));
}

function quietHttp(): HttpClient {
  return {
    async getJson() {
      return { pairs: [] };
    },
    async postJson() {
      return {};
    },
  } as unknown as HttpClient;
}

function flowRpc(fundingCalls: number[]): RpcPool {
  return {
    async mintFacts() {
      return {
        mintAuthority: null,
        freezeAuthority: null,
        supplyRaw: '1000000000',
        decimals: 6,
      };
    },
    async holderFacts() {
      return { top10HolderPct: 10, largestHolderPct: 4, topHolderOwners: [], holderSample: 4 };
    },
    async lpStatus() {
      return undefined;
    },
    async recentFlow() {
      return linkedFlow();
    },
    async attachFunding(points: FlowPoint[], limit: number) {
      fundingCalls.push(limit);
      return points;
    },
  } as unknown as RpcPool;
}
