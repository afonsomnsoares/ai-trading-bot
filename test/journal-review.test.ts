import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatJournalReview, reviewJournal } from '../src/journalReview.js';

function line(type: string, payload: unknown): string {
  return JSON.stringify({ at: '2026-12-16T00:00:00.000Z', runId: 'review', type, payload });
}

describe('journal review', () => {
  it('counts one cluster, one shill, one challenger kill, and one strict bundle kill', () => {
    const text = [
      line('cluster', { score: 64 }),
      line('social', { label: 'shill' }),
      line('challenger', { action: 'kill', analystScore: 80 }),
      line('filter', {
        decision: 'kill',
        failures: [{ rule: 'bundle_cluster', reason: 'cluster score 80' }],
      }),
    ].join('\n');

    const review = reviewJournal(text);
    assert.equal(review.cluster.count, 1);
    assert.equal(review.cluster.scores?.min, 64);
    assert.equal(review.cluster.scores?.max, 64);
    assert.equal(review.cluster.scores?.average, 64);
    assert.deepEqual(review.cluster.scores?.histogram, { '60-69': 1 });
    assert.equal(review.bundleWatch, 0);
    assert.equal(review.strictKills, 1);
    assert.deepEqual(review.social, { organic: 0, shill: 1, mixed: 0, thin: 0, other: 0 });
    assert.deepEqual(
      {
        clear: review.challenger.clear,
        reduce: review.challenger.reduce,
        kill: review.challenger.kill,
        cutsAnalystWouldPass: review.challenger.cutsAnalystWouldPass,
        cutsAnalystUnknown: review.challenger.cutsAnalystUnknown,
      },
      { clear: 0, reduce: 0, kill: 1, cutsAnalystWouldPass: 1, cutsAnalystUnknown: 0 },
    );

    const report = formatJournalReview(review);
    assert.match(report, /^cluster 1$/m);
    assert.match(report, /scores min 64 max 64 average 64/);
    assert.match(report, /histogram 60-69 1/);
    assert.match(report, /bundle-watch 0/);
    assert.match(report, /strict bundle_cluster kills 1/);
    assert.match(report, /social organic 0 shill 1 mixed 0 thin 0 other 0/);
    assert.match(report, /challenger clear 0 reduce 0 kill 1/);
    assert.match(report, /cuts analyst would still pass \(>= 70\) 1/);
    assert.match(report, /cuts analyst score unknown 0/);
  });

  it('leaves a missing analyst score unknown and ignores a non-numeric cluster score', () => {
    const text = [
      '',
      'not json',
      line('cluster', { score: '70' }),
      line('social', { label: 'spam' }),
      line('challenger', { action: 'reduce' }),
      line('challenger', { action: 'kill', analystScore: 69 }),
      line('challenger', { action: 'clear', analystScore: 90 }),
      line('bundle-watch', { score: 55 }),
      line('filter', { decision: 'kill', failures: [{ rule: 'min_liquidity', reason: 'thin' }] }),
      line('filter', { decision: 'pass', failures: [{ rule: 'bundle_cluster', reason: 'not a kill' }] }),
    ].join('\n');

    const review = reviewJournal(text);
    assert.equal(review.cluster.count, 1);
    assert.equal(review.cluster.scores, null);
    assert.equal(review.bundleWatch, 1);
    assert.equal(review.strictKills, 0);
    assert.equal(review.social.other, 1);
    assert.equal(review.challenger.clear, 1);
    assert.equal(review.challenger.reduce, 1);
    assert.equal(review.challenger.kill, 1);
    assert.equal(review.challenger.cutsAnalystWouldPass, 0);
    assert.equal(review.challenger.cutsAnalystUnknown, 1);
    assert.match(formatJournalReview(review), /scores none/);
  });
});
