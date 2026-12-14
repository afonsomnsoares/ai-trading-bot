import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PublicKey } from '@solana/web3.js';
import { HttpError } from '../src/net/http.js';
import { earlySlotBundle } from '../src/sources/bundle.js';
import { PumpFunSource } from '../src/sources/index.js';
import { bondingProgressPct, parseJupiterPumpTokens, parsePumpCoins } from '../src/sources/parse.js';
import { creatorFromCurve, PUMP_INITIAL_REAL_TOKEN_RESERVES, parseBondingCurve } from '../src/sources/rpc.js';

const MINT = 'GoodTokenMnt111111111111111111111111111111';

describe('pump.fun discovery', () => {
  it('keeps bonding-curve progress and does not treat complete as burned LP', () => {
    const rows = parsePumpCoins([
      {
        mint: MINT,
        symbol: 'CURVE',
        name: 'Curve',
        created_timestamp: 1_700_000_000,
        complete: false,
        real_token_reserves: Number(PUMP_INITIAL_REAL_TOKEN_RESERVES / 2n),
        twitter: 'https://x.com/example',
        creator: 'So11111111111111111111111111111111111111112',
      },
    ]);
    assert.equal(rows[0]?.lpBurnedOrLocked, undefined);
    assert.equal(rows[0]?.devWallet, 'So11111111111111111111111111111111111111112');
    assert.equal(rows[0]?.bondingComplete, false);
    assert.ok(Math.abs((rows[0]?.bondingProgressPct ?? 0) - 50) < 0.01);
    assert.equal(rows[0]?.socialNote, 'https://x.com/example');
    assert.equal(bondingProgressPct(undefined, true), 100);
  });

  it('reads Jupiter recent tokens and ignores other launchpads', () => {
    const rows = parseJupiterPumpTokens([
      {
        id: MINT,
        symbol: 'PUMP',
        name: 'Pump',
        launchpad: 'pump.fun',
        usdPrice: 0.00001,
        liquidity: 22000,
        holderCount: 40,
        createdAt: '2026-12-04T20:00:00Z',
        stats5m: { buyVolume: 1000, sellVolume: 250, numBuys: 12, numSells: 4, numTraders: 9, priceChange: 6 },
      },
      { id: 'OtherMint11111111111111111111111111111111111', symbol: 'NO', launchpad: 'raydium-launchlab' },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.source, 'pumpfun');
    assert.equal(rows[0]?.volume5mUsd, 1250);
    assert.equal(rows[0]?.uniqueBuyers5m, 9);
    assert.equal(rows[0]?.holderCount, 40);
    assert.equal(rows[0]?.lpBurnedOrLocked, undefined);
  });

  it('falls back to Jupiter when the configured Pump route 404s', async () => {
    const calls: string[] = [];
    const http = {
      async getJson(url: string) {
        calls.push(url);
        if (url.includes('pump.fun')) throw new HttpError(404, url);
        return [{ id: MINT, symbol: 'JUP', name: 'Jup', launchpad: 'pump.fun', usdPrice: 1 }];
      },
      async postJson() {
        return {};
      },
    };
    const source = new PumpFunSource(http, 'https://frontend-api-v3.pump.fun/coins', 'https://lite-api.jup.ag/tokens/v2/recent');
    const rows = await source.discover(5);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.symbol, 'JUP');
    assert.equal(calls.length, 2);
  });
});

describe('curve and early-slot bundle', () => {
  it('decodes a 49-byte curve and refuses a short account', () => {
    const data = new Uint8Array(49);
    writeU64(data, 24, PUMP_INITIAL_REAL_TOKEN_RESERVES / 2n);
    const half = parseBondingCurve(data);
    assert.equal(half?.complete, false);
    assert.ok(Math.abs((half?.progressPct ?? 0) - 50) < 0.01);
    data[48] = 1;
    assert.equal(parseBondingCurve(data)?.complete, true);
    assert.equal(parseBondingCurve(data)?.progressPct, 100);
    assert.equal(parseBondingCurve(new Uint8Array(10)), undefined);
    const creator = new PublicKey('So11111111111111111111111111111111111111112');
    const withCreator = new Uint8Array(81);
    writeU64(withCreator, 24, PUMP_INITIAL_REAL_TOKEN_RESERVES / 2n);
    withCreator.set(creator.toBytes(), 49);
    assert.equal(parseBondingCurve(withCreator)?.creator, creator.toBase58());
    assert.equal(creatorFromCurve(data), undefined);
  });

  it('flags only an early slot cluster on a young mint', () => {
    const slots = [10, 10, 10, 10, 10, 10, 11, 12];
    const hit = earlySlotBundle(slots, 120);
    assert.equal(hit?.count, 6);
    assert.equal(hit?.slot, 10);
    assert.equal(earlySlotBundle(slots, 4_000), undefined);
    assert.equal(earlySlotBundle([1, 2, 3], 30), undefined);
  });
});

function writeU64(data: Uint8Array, offset: number, value: bigint): void {
  for (let index = 0; index < 8; index += 1) data[offset + index] = Number((value >> BigInt(index * 8)) & 0xffn);
}
