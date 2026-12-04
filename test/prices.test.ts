import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PriceBook, jupiterUsdPrice } from '../src/sources/prices.js';
import { WSOL_MINT } from '../src/types.js';

describe('held-position prices', () => {
  it('refetches a held mint after the max age without a scout listing', async () => {
    const calls: string[] = [];
    let dexPrice = 1;
    const http = {
      async getJson(url: string) {
        calls.push(url);
        if (url.includes('dex/tokens')) {
          return { pairs: [{ chainId: 'solana', priceUsd: String(dexPrice), baseToken: { address: MINT }, quoteToken: { address: WSOL_MINT } }] };
        }
        return { [MINT]: { usdPrice: 9 } };
      },
      async postJson() {
        return {};
      },
    };
    const book = new PriceBook(http, 'https://api.dexscreener.com', 'https://lite-api.jup.ag/price/v3');
    book.remember(MINT, 1, 0);
    const cached = await book.mark(MINT, 10_000, 5_000);
    assert.equal(cached, 1);
    assert.equal(calls.length, 0);

    dexPrice = 2;
    const fresh = await book.mark(MINT, 10_000, 20_000);
    assert.equal(fresh, 2);
    assert.equal(calls.length, 1);
  });

  it('uses the Jupiter price when DexScreener misses', async () => {
    const http = {
      async getJson(url: string) {
        if (url.includes('dex/tokens')) return { pairs: [] };
        return { [MINT]: { usdPrice: 0.42 } };
      },
      async postJson() {
        return {};
      },
    };
    const book = new PriceBook(http, 'https://api.dexscreener.com', 'https://lite-api.jup.ag/price/v3');
    const price = await book.mark(MINT, 0, 1_000);
    assert.equal(price, 0.42);
    assert.equal(jupiterUsdPrice({ [MINT]: { usdPrice: '1.5' } }, MINT), 1.5);
  });
});

const MINT = 'GoodTokenMnt111111111111111111111111111111';
