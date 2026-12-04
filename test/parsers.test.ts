import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { textFromResponses } from '../src/agents/narrator.js';
import { parseDexScreenerPairs, parseGeckoPools, parsePumpCoins, parseRaydiumPools } from '../src/sources/parse.js';
import { parseMintAccount } from '../src/sources/rpc.js';
import { WSOL_MINT } from '../src/types.js';

const TOKEN = 'GoodTokenMnt111111111111111111111111111111';

describe('source parsers', () => {
  it('reads a DexScreener pair and keeps the non-SOL side', () => {
    const rows = parseDexScreenerPairs({
      pairs: [
        {
          chainId: 'solana',
          dexId: 'raydium',
          pairAddress: 'Pair11111111111111111111111111111111111111',
          baseToken: { address: TOKEN, symbol: 'GOOD', name: 'Good' },
          quoteToken: { address: WSOL_MINT, symbol: 'SOL', name: 'Sol' },
          priceUsd: '0.002',
          liquidity: { usd: 22000 },
          volume: { m5: 3000, h24: 90000 },
          txns: { m5: { buys: 12, sells: 4 } },
          priceChange: { m5: 6 },
          pairCreatedAt: 1_700_000_000_000,
        },
      ],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.mint, TOKEN);
    assert.equal(rows[0]?.symbol, 'GOOD');
    assert.equal(rows[0]?.liquidityUsd, 22000);
    assert.equal(rows[0]?.buys5m, 12);
  });

  it('reads gecko, pump, and raydium payloads without throwing on missing fields', () => {
    const gecko = parseGeckoPools({
      data: [
        {
          attributes: {
            name: 'GOOD / SOL',
            address: 'pool',
            base_token_price_usd: '0.01',
            reserve_in_usd: '18000',
            volume_usd: { m5: '100', h24: '2000' },
            pool_created_at: '2026-01-01T00:00:00Z',
          },
          relationships: { base_token: { data: { id: `solana_${TOKEN}` } } },
        },
      ],
    });
    assert.equal(gecko[0]?.mint, TOKEN);
    assert.equal(gecko[0]?.liquidityUsd, 18000);

    const pumps = parsePumpCoins([{ mint: TOKEN, symbol: 'GOOD', name: 'Good', created_timestamp: 1_700_000_000 }]);
    assert.equal(pumps[0]?.mint, TOKEN);
    assert.equal(pumps[0]?.lpBurnedOrLocked, undefined);

    const pools = parseRaydiumPools({
      data: {
        data: [
          {
            id: 'pool',
            mintA: { address: TOKEN, symbol: 'GOOD' },
            mintB: { address: WSOL_MINT, symbol: 'WSOL' },
            tvl: 40000,
            price: 0.01,
            burnPercent: 99,
            lpMint: 'LpMint1111111111111111111111111111111111111',
          },
        ],
      },
    });
    assert.equal(pools[0]?.mint, TOKEN);
    assert.equal(pools[0]?.lpBurnedOrLocked, true);
  });

  it('treats a missing mint account as unknown, not as revoked', () => {
    const facts = parseMintAccount(undefined);
    assert.equal(facts.mintAuthority, undefined);
    const revoked = parseMintAccount({
      parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, supply: '10', decimals: 6 } },
    });
    assert.equal(revoked.mintAuthority, null);
    assert.equal(revoked.freezeAuthority, null);
  });

  it('pulls text out of a responses payload', () => {
    const text = textFromResponses({
      output: [{ content: [{ type: 'output_text', text: 'Risk stays with the risk agent.' }] }],
    });
    assert.equal(text, 'Risk stays with the risk agent.');
  });
});
