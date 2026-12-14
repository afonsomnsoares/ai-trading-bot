import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Keypair, type Connection, type PublicKey } from '@solana/web3.js';
import { applyFilters } from '../src/agents/filter.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { block0SniperPct } from '../src/sources/block0.js';
import { earlySlotBundle } from '../src/sources/bundle.js';
import { devHoldPct } from '../src/sources/devWallet.js';
import { MemoryHolderBook, mergeSnapshot, OnChainEnricher } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import { honeypotFromRoundTrip } from '../src/sources/honeypot.js';
import { loadDevTokenBalance, parseMintAccount } from '../src/sources/rpc.js';
import type { RpcPool } from '../src/sources/rpcPool.js';
import { transferTaxBpsFromMintJson, transferTaxPct } from '../src/sources/tokenTax.js';
import { WSOL_MINT, type SecuritySnapshot, type TokenCandidate } from '../src/types.js';
import type { HttpClient } from '../src/net/http.js';

const config = loadConfig(path.resolve('config/fixture.json'));
const NOW = 1_700_000_000_000;
const DEV = 'AuthWallet111111111111111111111111111111111';

describe('rug measurements', () => {
  it('classifies a sell that returns under half the probe as a trap', () => {
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10', soldRaw: '5' }), 'clean');
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10000000', soldRaw: '5000000' }), 'clean');
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10', soldRaw: '4' }), 'trap');
    assert.equal(honeypotFromRoundTrip({ spentRaw: '10000000', soldRaw: '1000000' }), 'trap');
    assert.throws(() => honeypotFromRoundTrip({ spentRaw: 'nope', soldRaw: '1' }));
    assert.throws(() => honeypotFromRoundTrip({ spentRaw: '1', soldRaw: '1.5' }));
  });

  it('rounds dev hold and leaves a missing or zero supply unknown', () => {
    assert.equal(devHoldPct(undefined, '100'), undefined);
    assert.equal(devHoldPct('100', undefined), undefined);
    assert.equal(devHoldPct('100', '0'), undefined);
    assert.equal(devHoldPct('0', '100'), 0);
    assert.equal(devHoldPct('250000000000000', '1000000000000000'), 25);
    assert.equal(devHoldPct('1', '6'), 16.67);
    assert.equal(devHoldPct('1', '3'), 33.33);
  });

  it('reads a Token-2022 newer transfer fee and does not treat a missing field as zero', () => {
    assert.equal(transferTaxBpsFromMintJson({ transferFeeBasisPoints: 100 }), 100);
    assert.equal(transferTaxBpsFromMintJson({ transferFeeBasisPoints: 0 }), 0);
    assert.equal(transferTaxBpsFromMintJson({}), undefined);
    assert.equal(transferTaxBpsFromMintJson(undefined), undefined);
    assert.equal(
      transferTaxBpsFromMintJson({
        transferFeeConfig: {
          newerTransferFee: { transferFeeBasisPoints: 250 },
          olderTransferFee: { transferFeeBasisPoints: 50 },
        },
      }),
      250,
    );
    assert.equal(
      transferTaxBpsFromMintJson({
        transferFeeConfig: {
          newerTransferFee: { transferFeeBasisPoints: 0 },
          olderTransferFee: { transferFeeBasisPoints: 500 },
        },
      }),
      0,
    );
    assert.equal(transferTaxPct(undefined), undefined);
    assert.equal(transferTaxPct(0), 0);
    assert.equal(transferTaxPct(250), 2.5);

    const plain = parseMintAccount({
      parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, supply: '10', decimals: 6 } },
    });
    assert.equal(plain.mintAuthority, null);
    assert.equal(plain.freezeAuthority, null);
    assert.equal(plain.transferFeeBps, undefined);

    const taxed = parseMintAccount({
      parsed: {
        type: 'mint',
        info: {
          mintAuthority: null,
          freezeAuthority: 'FreezeAuth11111111111111111111111111111111',
          supply: '10',
          decimals: 6,
          extensions: [
            {
              extension: 'transferFeeConfig',
              state: {
                olderTransferFee: { transferFeeBasisPoints: 50 },
                newerTransferFee: { transferFeeBasisPoints: 250 },
              },
            },
          ],
        },
      },
    });
    assert.equal(taxed.mintAuthority, null);
    assert.equal(taxed.freezeAuthority, 'FreezeAuth11111111111111111111111111111111');
    assert.equal(taxed.supplyRaw, '10');
    assert.equal(taxed.decimals, 6);
    assert.equal(taxed.transferFeeBps, 250);
  });

  it('measures the oldest slot without using the bundle thresholds', () => {
    assert.equal(block0SniperPct([]), undefined);
    assert.equal(block0SniperPct([1, 2, 3]), undefined);
    assert.equal(block0SniperPct([1, 1, 1, 2]), 75);
    assert.equal(block0SniperPct([1, 2, 3, 4, 5, 1]), 33.33);
    assert.equal(block0SniperPct([4, 4, 4, 8, 9, 10, 11, 12]), 37.5);
    assert.equal(earlySlotBundle([1, 1, 1, 2], 30), undefined);
  });

  it('sums the dev balance and treats a failed Token-2022 read as unknown', async () => {
    const owner = Keypair.generate().publicKey.toBase58();
    const mint = Keypair.generate().publicKey.toBase58();
    const calls: string[] = [];
    const connection = fakeConnection(calls, async (kind) => {
      if (kind === 'mint') return [tokenAccount(mint, '100')];
      return [tokenAccount(mint, '50'), tokenAccount('other-mint', '999')];
    });
    assert.equal(await loadDevTokenBalance(connection, owner, mint), '150');
    assert.deepEqual(calls, ['mint', 'program:TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);

    const missed = fakeConnection([], async (kind) => {
      if (kind === 'program') throw new Error('token-2022 unavailable');
      return [tokenAccount(mint, '100')];
    });
    assert.equal(await loadDevTokenBalance(missed, owner, mint), undefined);

    const empty = fakeConnection([], async () => []);
    assert.equal(await loadDevTokenBalance(empty, owner, mint), '0');

    let used = false;
    const unused = fakeConnection([], async () => {
      used = true;
      return [];
    });
    assert.equal(await loadDevTokenBalance(unused, 'not-a-wallet', mint), undefined);
    assert.equal(used, false);
  });
});

describe('rug filter rules', () => {
  it('keeps the fixture CLEAN candidate passing while the new checks are off', () => {
    assert.equal(config.filters.honeypot, 'off');
    assert.equal(config.filters.maxDevHoldPct, 0);
    assert.equal(config.filters.maxTransferTaxPct, 0);
    assert.equal(config.filters.maxBlock0SniperPct, 0);
    assert.equal(config.filters.curveEntry, 'deny');

    const { candidate, snap } = cleanPair();
    const pass = applyFilters(candidate, snap, config.filters);
    assert.equal(pass.decision, 'pass', JSON.stringify(pass.failures));

    const dirty = applyFilters(
      candidate,
      { ...snap, honeypot: 'trap', devHoldPct: 99, transferTaxPct: 99, block0SniperPct: 99 },
      config.filters,
    );
    assert.equal(dirty.decision, 'pass', JSON.stringify(dirty.failures));
  });

  it('kills a trap or an unknown sell quote only when honeypot is require', () => {
    const { candidate, snap } = cleanPair();
    const armed = {
      ...config.filters,
      honeypot: 'require' as const,
      maxDevHoldPct: 10,
      maxTransferTaxPct: 5,
      maxBlock0SniperPct: 20,
    };
    const trap = applyFilters(
      candidate,
      { ...snap, honeypot: 'trap', devHoldPct: 1, transferTaxPct: 0, block0SniperPct: 1 },
      armed,
    );
    assert.equal(trap.decision, 'kill');
    assert.deepEqual(
      trap.failures.map((failure) => failure.rule),
      ['honeypot'],
    );

    const unknown = applyFilters(candidate, snap, { ...config.filters, honeypot: 'require' });
    assert.equal(unknown.decision, 'kill');
    assert.equal(unknown.failures.find((failure) => failure.rule === 'honeypot')?.reason, 'round trip quote unknown; fail closed');

    const clean = applyFilters(candidate, { ...snap, honeypot: 'clean' }, { ...config.filters, honeypot: 'require' });
    assert.equal(clean.decision, 'pass', JSON.stringify(clean.failures));
    assert.ok(clean.observations.some((note) => note.includes('honeypot round trip is clean')));
  });

  it('enforces dev, tax, and block0 caps and kills when those figures are unknown', () => {
    const { candidate, snap } = cleanPair();
    const caps = { ...config.filters, maxDevHoldPct: 10, maxTransferTaxPct: 5, maxBlock0SniperPct: 20 };
    const known = { ...snap, devHoldPct: 10, transferTaxPct: 5, block0SniperPct: 20 };
    assert.equal(applyFilters(candidate, known, caps).decision, 'pass');

    const overDev = applyFilters(candidate, { ...known, devHoldPct: 10.01 }, caps);
    assert.deepEqual(rules(overDev), ['max_dev_hold']);
    const overTax = applyFilters(candidate, { ...known, transferTaxPct: 5.01 }, caps);
    assert.deepEqual(rules(overTax), ['max_transfer_tax']);
    const overBlock0 = applyFilters(candidate, { ...known, block0SniperPct: 20.01 }, caps);
    assert.deepEqual(rules(overBlock0), ['max_block0_snipers']);

    const missing = applyFilters(candidate, snap, caps);
    assert.deepEqual(rules(missing).sort(), ['max_block0_snipers', 'max_dev_hold', 'max_transfer_tax']);
  });

  it('allows an in-progress curve with unknown LP only when curve entry is allow', () => {
    const { candidate, snap } = cleanPair();
    const open: SecuritySnapshot = {
      ...snap,
      lpBurnedOrLocked: undefined,
      lpEvidence: undefined,
      bondingProgressPct: 42,
      bondingComplete: false,
    };
    const denied = applyFilters(candidate, open, { ...config.filters, curveEntry: 'deny' });
    assert.ok(rules(denied).includes('lp_burned_or_locked'));

    const allowed = applyFilters(candidate, open, { ...config.filters, curveEntry: 'allow' });
    assert.equal(allowed.decision, 'pass', JSON.stringify(allowed.failures));
    assert.ok(allowed.observations.includes('curve entry is allowed; LP burn is still unproven'));
    assert.equal(rules(allowed).includes('lp_burned_or_locked'), false);

    const complete = applyFilters(
      candidate,
      { ...open, bondingComplete: true, bondingProgressPct: 100 },
      { ...config.filters, curveEntry: 'allow' },
    );
    assert.ok(rules(complete).includes('lp_burned_or_locked'));

    const unlocked = applyFilters(
      candidate,
      { ...open, lpBurnedOrLocked: false, lpEvidence: 'lp still with deployer' },
      { ...config.filters, curveEntry: 'allow' },
    );
    assert.ok(rules(unlocked).includes('lp_burned_or_locked'));

    const noProgress = applyFilters(
      candidate,
      { ...snap, lpBurnedOrLocked: undefined, bondingProgressPct: undefined, bondingComplete: false },
      { ...config.filters, curveEntry: 'allow' },
    );
    assert.ok(rules(noProgress).includes('lp_burned_or_locked'));

    const mintOpen = applyFilters(
      candidate,
      { ...open, mintAuthority: undefined },
      { ...config.filters, curveEntry: 'allow' },
    );
    assert.ok(rules(mintOpen).includes('mint_authority_revoked'));
    assert.equal(rules(mintOpen).includes('lp_burned_or_locked'), false);

    const freezeOpen = applyFilters(
      candidate,
      { ...open, freezeAuthority: 'FreezeAuth11111111111111111111111111111111' },
      { ...config.filters, curveEntry: 'allow' },
    );
    assert.ok(rules(freezeOpen).includes('freeze_authority_revoked'));
    assert.equal(rules(freezeOpen).includes('lp_burned_or_locked'), false);
  });
});

describe('enricher rug facts', () => {
  it('keeps a fixture row offline and still computes a known dev hold', async () => {
    const calls: string[] = [];
    const { candidate } = cleanPair();
    assert.ok(candidate.hint);
    const row: TokenCandidate = {
      ...candidate,
      hint: {
        ...candidate.hint,
        devWallet: DEV,
        devBalanceRaw: '250000000000000',
        honeypot: 'clean',
        bondingComplete: true,
      },
    };
    const enricher = new OnChainEnricher(withFilters({ honeypot: 'require' }), 'paper', throwingHttp(calls), throwingRpc(calls), new MemoryHolderBook());
    const snap = await enricher.enrich(row, NOW);
    assert.deepEqual(calls, []);
    assert.equal(snap.devHoldPct, 25);
    assert.equal(snap.honeypot, 'clean');
    assert.equal(snap.migrationReady, true);

    const preset: TokenCandidate = {
      ...row,
      hint: { ...row.hint!, devHoldPct: 7 },
    };
    const kept = await enricher.enrich(preset, NOW);
    assert.equal(kept.devHoldPct, 7);
    assert.deepEqual(calls, []);
  });

  it('quotes a buy then a sell, and does not lower bundle percent with the block0 share', async () => {
    const urls: string[] = [];
    let balanceReads = 0;
    const http = quoteHttp(urls, { outAmount: '1000000' });
    const rpc = measurementRpc({
      slots: [4, 4, 4, 8, 9, 10, 11, 12],
      onBalance: () => {
        balanceReads += 1;
        return '250000000';
      },
    });
    const enricher = new OnChainEnricher(withFilters({ honeypot: 'require' }), 'paper', http, rpc, new MemoryHolderBook());
    const snap = await enricher.enrich(passableLive({ honeypot: 'clean', transferTaxPct: 9, block0SniperPct: 5 }), NOW);
    const quoteUrls = urls.filter((url) => url.includes('/quote'));
    assert.equal(quoteUrls.length, 2);
    const buy = new URL(quoteUrls[0] ?? '').searchParams;
    assert.equal(buy.get('inputMint'), WSOL_MINT);
    assert.equal(buy.get('outputMint'), liveCandidate().mint);
    assert.equal(buy.get('amount'), '10000000');
    const sell = new URL(quoteUrls[1] ?? '').searchParams;
    assert.equal(sell.get('inputMint'), liveCandidate().mint);
    assert.equal(sell.get('outputMint'), WSOL_MINT);
    assert.equal(sell.get('amount'), '1000000');
    assert.equal(snap.honeypot, 'trap');
    assert.equal(snap.bundlePct, 12);
    assert.equal(snap.block0SniperPct, 37.5);
    assert.equal(snap.transferTaxPct, 2.5);
    assert.equal(snap.devHoldPct, 25);
    assert.equal(snap.devBalanceRaw, '250000000');
    assert.equal(balanceReads, 1);

    const quietUrls: string[] = [];
    const quiet = new OnChainEnricher(config, 'paper', quoteHttp(quietUrls, { outAmount: '1000000' }), rpc, new MemoryHolderBook());
    const skipped = await quiet.enrich(liveCandidate(), NOW);
    assert.equal(quietUrls.some((url) => url.includes('/quote')), false);
    assert.equal(skipped.honeypot, undefined);
    assert.equal(skipped.bundlePct, 12);
  });

  it('skips the honeypot quotes when another hard rule already fails', async () => {
    const urls: string[] = [];
    const enricher = new OnChainEnricher(
      withFilters({ honeypot: 'require' }),
      'paper',
      quoteHttp(urls, { outAmount: '9000000' }),
      measurementRpc({ slots: [] }),
      new MemoryHolderBook(),
    );
    const snap = await enricher.enrich(liveCandidate({ honeypot: 'clean' }), NOW);
    assert.equal(urls.some((url) => url.includes('/quote')), false);
    assert.equal(snap.honeypot, undefined);
  });

  it('leaves honeypot unknown when the sell quote is missing, throws, or decimals are unknown', async () => {
    const urls: string[] = [];
    const down = new OnChainEnricher(
      withFilters({ honeypot: 'require' }),
      'paper',
      quoteHttp(urls, () => {
        throw new Error('jupiter down');
      }),
      measurementRpc({ slots: [1, 2], feeBps: undefined }),
      new MemoryHolderBook(),
    );
    const failed = await down.enrich(passableLive({ honeypot: 'clean', block0SniperPct: 5 }), NOW);
    assert.equal(failed.honeypot, undefined);
    assert.equal(failed.block0SniperPct, 5);
    assert.equal(failed.bundlePct, 12);

    const missing = await new OnChainEnricher(
      withFilters({ honeypot: 'require' }),
      'paper',
      quoteHttp([], { routePlan: [] }),
      measurementRpc({ slots: [4, 4, 4, 8, 9, 10, 11, 12] }),
      new MemoryHolderBook(),
    ).enrich(passableLive({ honeypot: 'clean' }), NOW);
    assert.equal(missing.honeypot, undefined);

    const noDecimalsUrls: string[] = [];
    const noDecimals = await new OnChainEnricher(
      withFilters({ honeypot: 'require' }),
      'paper',
      quoteHttp(noDecimalsUrls, { outAmount: '1000000' }),
      measurementRpc({ slots: [], decimals: undefined, feeBps: undefined }),
      new MemoryHolderBook(),
    ).enrich(liveCandidate({ honeypot: 'clean' }), NOW);
    assert.equal(noDecimals.honeypot, undefined);
    assert.equal(noDecimalsUrls.some((url) => url.includes('/quote')), false);
  });
});

function cleanPair(): { candidate: TokenCandidate; snap: SecuritySnapshot } {
  const candidate = fixtureCandidates(NOW)[0];
  assert.ok(candidate);
  const snap = mergeSnapshot({
    candidate,
    now: NOW,
    mode: 'paper',
    bundleMode: config.filters.bundleMode,
    smartWallets: config.risk.smartMoneyWallets,
  });
  return { candidate, snap };
}

function withFilters(patch: Partial<AppConfig['filters']>): AppConfig {
  return { ...config, filters: { ...config.filters, ...patch } };
}

function rules(verdict: { failures: Array<{ rule: string }> }): string[] {
  return verdict.failures.map((failure) => failure.rule);
}

function passableLive(extra: Partial<TokenCandidate> = {}): TokenCandidate {
  return liveCandidate({
    liquidityUsd: 20_000,
    volume5mUsd: 5_000,
    lpBurnedOrLocked: true,
    lpEvidence: 'burned in the test',
    ...extra,
  });
}

function liveCandidate(extra: Partial<TokenCandidate> = {}): TokenCandidate {
  const candidate = fixtureCandidates(NOW)[0];
  assert.ok(candidate);
  return {
    mint: candidate.mint,
    symbol: 'LIVE',
    name: 'Live',
    source: 'dexscreener',
    bundlePct: 12,
    bundleEvidence: 'source',
    devWallet: DEV,
    createdAtMs: NOW - 2 * 60 * 60 * 1000,
    ...extra,
  };
}

function quoteHttp(urls: string[], quote: unknown | (() => unknown)): HttpClient {
  return {
    async getJson(url: string) {
      urls.push(url);
      if (url.includes('/quote')) {
        if (typeof quote === 'function') return quote();
        return quote;
      }
      return { pairs: [] };
    },
    async postJson() {
      return {};
    },
  } as unknown as HttpClient;
}

function measurementRpc(input: {
  slots: number[];
  onBalance?: () => string | undefined;
  decimals?: number;
  feeBps?: number;
}): RpcPool {
  return {
    async mintFacts() {
      return {
        mintAuthority: null,
        freezeAuthority: null,
        supplyRaw: '1000000000',
        decimals: input.decimals === undefined && !('decimals' in input) ? 6 : input.decimals,
        transferFeeBps: input.feeBps === undefined && !('feeBps' in input) ? 250 : input.feeBps,
      };
    },
    async holderFacts() {
      return { top10HolderPct: 10, largestHolderPct: 4, topHolderOwners: [], holderSample: 4 };
    },
    async lpStatus() {
      return undefined;
    },
    async recentSlots() {
      return input.slots;
    },
    async devTokenBalanceRaw() {
      return input.onBalance ? input.onBalance() : '250000000';
    },
  } as unknown as RpcPool;
}

function throwingHttp(calls: string[]): HttpClient {
  return {
    async getJson(url: string) {
      calls.push(url);
      throw new Error('network');
    },
    async postJson(url: string) {
      calls.push(url);
      throw new Error('network');
    },
  } as unknown as HttpClient;
}

function throwingRpc(calls: string[]): RpcPool {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        calls.push(`rpc:${String(prop)}`);
        return async () => {
          throw new Error('rpc');
        };
      },
    },
  ) as RpcPool;
}

function tokenAccount(mint: string, amount: string): { account: { data: unknown } } {
  return { account: { data: { parsed: { info: { mint, tokenAmount: { amount } } } } } };
}

function fakeConnection(
  calls: string[],
  handler: (kind: 'mint' | 'program') => Promise<Array<{ account: { data: unknown } }>>,
): Connection {
  return {
    async getParsedTokenAccountsByOwner(_owner: PublicKey, filter: { mint?: PublicKey; programId?: PublicKey }) {
      if (filter.mint) {
        calls.push('mint');
        return { value: await handler('mint') };
      }
      calls.push(`program:${filter.programId?.toBase58()}`);
      return { value: await handler('program') };
    },
  } as unknown as Connection;
}
