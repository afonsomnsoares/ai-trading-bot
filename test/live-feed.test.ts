import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JsonClient } from '../src/net/http.js';
import { parsePumpPortalEvent, PumpStreamSource, type MintSocket } from '../src/sources/pumpStream.js';
import { searchRecentPosts, socialScoreFromPosts } from '../src/sources/xSearch.js';

const MINT = 'GoodTokenMnt111111111111111111111111111111';
const DEV = 'So11111111111111111111111111111111111111112';

describe('pump stream', () => {
  it('keeps a create event and names the trader as the dev', () => {
    const row = parsePumpPortalEvent(
      {
        txType: 'create',
        mint: MINT,
        symbol: 'NEW',
        name: 'New',
        traderPublicKey: DEV,
        twitter: 'https://x.com/example',
      },
      1_700_000_000_000,
    );
    assert.equal(row?.source, 'pumpstream');
    assert.equal(row?.devWallet, DEV);
    assert.equal(row?.bondingComplete, false);
    assert.equal(parsePumpPortalEvent({ txType: 'buy', mint: MINT }, 0), undefined);
  });

  it('returns buffered creates and wakes a listener without opening a network socket', async () => {
    let sent = '';
    const socket = fakeSocket();
    const source = new PumpStreamSource('wss://example.test/stream', () => 1_700_000_000_000, () => socket.api);
    let woke = false;
    source.listen(() => {
      woke = true;
    });
    source.start();
    socket.open();
    assert.equal(JSON.parse(sent).method, 'subscribeNewToken');
    socket.message({ txType: 'create', mint: MINT, symbol: 'NEW', name: 'New', traderPublicKey: DEV });
    assert.equal(woke, true);
    const rows = await source.discover(5);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.mint, MINT);
    assert.equal((await source.discover(5)).length, 0);
    source.stop();

    function fakeSocket(): { api: MintSocket; open: () => void; message: (body: unknown) => void } {
      const openListeners: Array<() => void> = [];
      const messageListeners: Array<(event: { data: unknown }) => void> = [];
      const api: MintSocket = {
        send(data: string) {
          sent = data;
        },
        close() {
          return undefined;
        },
        addEventListener(type, listener) {
          if (type === 'open') openListeners.push(listener as () => void);
          if (type === 'message') messageListeners.push(listener as (event: { data: unknown }) => void);
        },
      };
      return {
        api,
        open: () => {
          for (const listener of openListeners) listener();
        },
        message: (body) => {
          for (const listener of messageListeners) listener({ data: JSON.stringify(body) });
        },
      };
    }
  });
});

describe('x search', () => {
  it('puts the bearer token in the header and scores paid language below a plain post', async () => {
    let seenUrl = '';
    let seenHeaders: Record<string, string> | undefined;
    const http: JsonClient = {
      async getJson(url, headers) {
        seenUrl = url;
        seenHeaders = headers;
        return { data: [{ text: 'paid caller on this mint' }, { text: 'chart' }] };
      },
      async postJson() {
        return undefined;
      },
    };
    const posts = await searchRecentPosts(http, 'secret-token', MINT);
    assert.equal(posts.length, 2);
    assert.equal(seenUrl.includes('secret-token'), false);
    assert.equal(seenUrl.includes(MINT), true);
    assert.equal(seenHeaders?.authorization, 'Bearer secret-token');
    assert.equal(socialScoreFromPosts(posts), 10);
    assert.equal(socialScoreFromPosts([{ text: 'just a chart' }]), 40);
    assert.equal(socialScoreFromPosts([]), undefined);
  });
});
