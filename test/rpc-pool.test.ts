import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isRetryableRpcError, isSafeToRetrySend, scrubUrl, TtlCache } from '../src/sources/rpcPool.js';

describe('rpc helpers', () => {
  it('retries rate limits and does not resend after a timeout', () => {
    assert.equal(isRetryableRpcError(new Error('429 Too Many Requests')), true);
    assert.equal(isRetryableRpcError(new Error('Invalid param')), false);
    assert.equal(isSafeToRetrySend(new Error('429 Too Many Requests')), true);
    assert.equal(isSafeToRetrySend(new Error('request timeout')), false);
    assert.equal(scrubUrl('failed https://mainnet.example/rpc?api-key=secret'), 'failed https://mainnet.example');
  });

  it('reuses a cached mint only inside the TTL', () => {
    let now = 0;
    const cache = new TtlCache<string>(1_000, () => now);
    cache.set('mint', 'revoked');
    assert.equal(cache.get('mint'), 'revoked');
    now = 1_001;
    assert.equal(cache.get('mint'), undefined);
  });
});
