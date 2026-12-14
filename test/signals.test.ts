import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyze } from '../src/agents/analyst.js';
import type { AppConfig } from '../src/config.js';
import type { JsonClient } from '../src/net/http.js';
import { buysFromParsedTransaction, CopyTradeSource, copyBuyCandidates, type WatchedSwap } from '../src/sources/copyTrade.js';
import { socialScoreFromNote } from '../src/sources/social.js';
import { WSOL_MINT, type SecuritySnapshot, type TokenCandidate } from '../src/types.js';
import { looksLikeAddress } from '../src/util.js';

const MINT = 'GoodTokenMnt111111111111111111111111111111';
const MINT_B = 'BadAuthMnt11111111111111111111111111111111';
const WALLET_A = 'WatchA111111111111111111111111111111111111';
const WALLET_B = 'WatchB111111111111111111111111111111111111';
const FOREIGN = 'Foreign11111111111111111111111111111111111';
const RPC = 'https://rpc.example';

const analyst: AppConfig['analyst'] = {
  minScore: 70,
  targets: { uniqueBuyers5m: 25, holderGrowthPct: 10, momentum5mPct: 15 },
  weights: { momentum: 0.3, buySellRatio: 0.2, uniqueBuyers: 0.2, holderGrowth: 0.15, smartMoney: 0.15 },
};

const candidate: TokenCandidate = { mint: MINT, symbol: 'QUIET', name: 'Quiet', source: 'copy' };

describe('copy-trade candidates', () => {
  it('ignores sells, foreign wallets, and bad mints, and counts distinct watched buyers', () => {
    assert.equal(looksLikeAddress(MINT), true);
    assert.equal(looksLikeAddress('not-a-mint'), false);
    const now = 1_700_000_000_000;
    const swaps: WatchedSwap[] = [
      { mint: MINT, wallet: WALLET_A, side: 'sell', symbol: 'PEPE' },
      { mint: MINT, wallet: FOREIGN, side: 'buy', symbol: 'PEPE' },
      { mint: 'not-a-mint', wallet: WALLET_A, side: 'buy', symbol: 'NOPE' },
      { mint: MINT, wallet: WALLET_A, side: 'buy', symbol: 'PEPE', atMs: 111 },
      { mint: MINT, wallet: WALLET_A, side: 'buy', symbol: 'PEPE' },
      { mint: MINT, wallet: WALLET_B, side: 'buy', symbol: 'PEPE' },
      { mint: MINT_B, wallet: WALLET_A, side: 'buy' },
    ];
    const rows = copyBuyCandidates(swaps, [WALLET_A, WALLET_B], now);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.mint, MINT);
    assert.equal(rows[0]?.source, 'copy');
    assert.equal(rows[0]?.symbol, 'PEPE');
    assert.equal(rows[0]?.name, 'PEPE');
    assert.equal(rows[0]?.copyTradeHits, 2);
    assert.equal(rows[1]?.mint, MINT_B);
    assert.equal(rows[1]?.symbol, MINT_B.slice(0, 4));
    assert.equal(rows[1]?.name, rows[1]?.symbol);
    assert.equal(rows[1]?.copyTradeHits, 1);
    assert.equal(rows[1]?.createdAtMs, now);
  });

  it('reads a jsonParsed transaction and skips wrapped SOL', () => {
    const tx = {
      blockTime: 1_700_000_000,
      meta: {
        preTokenBalances: [
          balance(MINT, WALLET_A, '1000000', 1),
          balance(MINT_B, WALLET_A, '5000000', 5),
          balance(WSOL_MINT, WALLET_A, '2000000000', 2),
          balance(MINT, FOREIGN, '1000000', 1),
          { mint: 12, owner: null },
        ],
        postTokenBalances: [
          balance(MINT, WALLET_A, '4000000', 4),
          balance(MINT_B, WALLET_A, '1000000', 1),
          balance(WSOL_MINT, WALLET_A, '1000000000', 1),
          balance(MINT, FOREIGN, '9000000', 9),
        ],
      },
    };
    const swaps = buysFromParsedTransaction(tx, WALLET_A);
    assert.deepEqual(
      swaps.map((swap) => ({ mint: swap.mint, wallet: swap.wallet, side: swap.side, atMs: swap.atMs })),
      [
        { mint: MINT, wallet: WALLET_A, side: 'buy', atMs: 1_700_000_000_000 },
        { mint: MINT_B, wallet: WALLET_A, side: 'sell', atMs: 1_700_000_000_000 },
      ],
    );
    assert.equal(buysFromParsedTransaction({ instructions: [] }, WALLET_A).length, 0);
    assert.equal(buysFromParsedTransaction('nope', WALLET_A).length, 0);
  });

  it('queries at most three wallets and throws on rpc failure instead of inventing a buy', async () => {
    const tx = {
      meta: {
        preTokenBalances: [balance(MINT, WALLET_A, '0', 0), balance(MINT_B, WALLET_A, '0', 0)],
        postTokenBalances: [balance(MINT, WALLET_A, '1000', 0.001), balance(MINT_B, WALLET_A, '2000', 0.002)],
      },
    };
    const { http, calls } = methodClient((method) => {
      if (method === 'getSignaturesForAddress') return { jsonrpc: '2.0', id: 1, result: [{ signature: 'sigBuy' }] };
      if (method === 'getTransaction') return { jsonrpc: '2.0', id: 1, result: tx };
      throw new Error(`unexpected ${method}`);
    });
    const source = new CopyTradeSource(http, RPC, [WALLET_A]);
    const capped = await source.discover(1);
    assert.equal(capped.length, 1);
    assert.equal(capped[0]?.source, 'copy');
    assert.equal(capped[0]?.mint, MINT);
    assert.equal(capped[0]?.copyTradeHits, 1);
    const open = await source.discover(5);
    assert.equal(open.length, 2);
    assert.equal(open.every((row) => row.source === 'copy'), true);

    const first = calls[0]?.body as { method?: string; params?: unknown[] };
    const second = calls[1]?.body as { method?: string; params?: unknown[] };
    assert.equal(calls[0]?.url, RPC);
    assert.equal(first.method, 'getSignaturesForAddress');
    assert.deepEqual(first.params, [WALLET_A, { limit: 5 }]);
    assert.equal(second.method, 'getTransaction');
    assert.deepEqual(second.params, ['sigBuy', { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);

    const idle = methodClient(() => ({ jsonrpc: '2.0', id: 1, result: [] }));
    const watched = await new CopyTradeSource(idle.http, RPC, ['a', 'b', 'c', 'd']).discover(5);
    assert.deepEqual(watched, []);
    assert.deepEqual(
      idle.calls.map((call) => (call.body as { params?: unknown[] }).params?.[0]),
      ['a', 'b', 'c'],
    );

    const empty = methodClient(() => {
      throw new Error('should not be called');
    });
    assert.deepEqual(await new CopyTradeSource(empty.http, RPC, []).discover(5), []);
    assert.equal(empty.calls.length, 0);

    const failing = methodClient(() => ({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'rpc down' } }));
    await assert.rejects(() => new CopyTradeSource(failing.http, RPC, [WALLET_A]).discover(5), /rpc down/);

    const httpError = methodClient(() => {
      throw new Error('HTTP 503 for https://rpc.example');
    });
    await assert.rejects(() => new CopyTradeSource(httpError.http, RPC, [WALLET_A]).discover(5), /HTTP 503/);
  });
});

describe('social score', () => {
  it('scores a stored note and leaves a blank note unscored', () => {
    assert.equal(socialScoreFromNote(undefined), undefined);
    assert.equal(socialScoreFromNote('  '), undefined);
    assert.equal(socialScoreFromNote('paid shoutout'), 10);
    assert.equal(socialScoreFromNote('KOL thread'), 10);
    assert.equal(socialScoreFromNote('this is an ad'), 10);
    assert.equal(socialScoreFromNote('sponsored post'), 10);
    assert.equal(socialScoreFromNote('https://x.com/example'), 40);
  });

  it('cannot lift a zero quantitative score by more than 6, and off matches a call with no social argument', () => {
    const now = 1_700_000_000_000;
    const previous = { holderCount: 10, at: now - 60_000 };
    const watch = ['watched-wallet'];
    const snap = quietSnap();
    const omitted = analyze(candidate, snap, previous, analyst, watch, now);
    const off = analyze(candidate, snap, previous, analyst, watch, now, 'off');
    assert.equal(omitted.score, 0);
    assert.equal(off.score, omitted.score);
    assert.equal(off.factors.some((factor) => factor.name === 'social'), false);

    const missing = analyze(candidate, snap, previous, analyst, watch, now, 'score');
    assert.equal(missing.score, omitted.score);
    assert.equal(missing.factors.some((factor) => factor.name === 'social'), false);

    const fromNote = analyze(candidate, { ...snap, socialNote: 'https://x.com/example' }, previous, analyst, watch, now, 'score');
    assert.equal(fromNote.score, 6);

    const nudged = analyze(candidate, { ...snap, socialScore: 100 }, previous, analyst, watch, now, 'score');
    assert.equal(nudged.score, 6);
    assert.ok(nudged.score - omitted.score <= 6);
    const social = nudged.factors.find((factor) => factor.name === 'social');
    assert.equal(social?.weight, 0);
    assert.match(social?.note ?? '', /\+6/);
    assert.equal('approved' in nudged, false);

    const ignored = analyze(candidate, { ...snap, socialScore: 100 }, previous, analyst, watch, now, 'off');
    assert.equal(ignored.score, omitted.score);
  });

  it('records migration readiness without changing the score when social signals are off', () => {
    const now = 1_700_000_000_000;
    const previous = { holderCount: 10, at: now - 60_000 };
    const watch = ['watched-wallet'];
    const snap = quietSnap({ priceChange5mPct: 15 });
    const ready = analyze(candidate, { ...snap, migrationReady: true }, previous, analyst, watch, now, 'off');
    const idle = analyze(candidate, { ...snap, migrationReady: false }, previous, analyst, watch, now, 'off');
    assert.ok(idle.score > 0);
    assert.equal(ready.score, idle.score);
    const migration = ready.factors.find((factor) => factor.name === 'migration');
    assert.equal(migration?.raw, 0);
    assert.equal(migration?.weight, 0);
    assert.equal(migration?.note, 'curve complete and LP present; not an approval');
    assert.equal(idle.factors.some((factor) => factor.name === 'migration'), false);
  });
});

function quietSnap(extra: Partial<SecuritySnapshot> = {}): SecuritySnapshot {
  return {
    mintValid: true,
    mintAuthority: null,
    freezeAuthority: null,
    supplyRaw: undefined,
    decimals: undefined,
    liquidityUsd: undefined,
    volume5mUsd: undefined,
    volume24hUsd: undefined,
    top10HolderPct: undefined,
    largestHolderPct: undefined,
    bundlePct: undefined,
    bundleEvidence: undefined,
    lpBurnedOrLocked: undefined,
    lpEvidence: undefined,
    uniqueBuyers5m: undefined,
    buys5m: undefined,
    sells5m: undefined,
    priceUsd: undefined,
    priceChange5mPct: undefined,
    ageSec: undefined,
    holderCount: 10,
    smartMoneyHits: 0,
    topHolderOwners: [],
    ...extra,
  };
}

function balance(mint: string, owner: string, amount: string, uiAmount: number) {
  return {
    mint,
    owner,
    uiTokenAmount: { amount, decimals: 6, uiAmount, uiAmountString: String(uiAmount) },
  };
}

function methodClient(respond: (method: string, params: unknown) => unknown): {
  http: JsonClient;
  calls: Array<{ url: string; body: unknown }>;
} {
  const calls: Array<{ url: string; body: unknown }> = [];
  const http: JsonClient = {
    async getJson() {
      throw new Error('copy source must not GET');
    },
    async postJson(url, body) {
      calls.push({ url, body });
      const record = body as { method?: string; params?: unknown };
      return respond(record.method ?? '', record.params);
    },
  };
  return { http, calls };
}
