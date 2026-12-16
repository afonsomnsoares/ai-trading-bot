import { asRecord, isFiniteNumber, round } from './util.js';

const ANALYST_PASS_SCORE = 70;

export interface ClusterScoreSummary {
  min: number;
  max: number;
  /** Mean of the numeric scores, rounded to 2 decimals. */
  average: number;
  /** Non-empty 10-point buckets. 100, below 0, and above 100 are their own buckets. */
  histogram: Record<string, number>;
}

export interface JournalReview {
  cluster: {
    count: number;
    /** Set when at least one cluster line has a numeric payload.score. */
    scores: ClusterScoreSummary | null;
  };
  bundleWatch: number;
  /** Filter kills whose failures include the bundle_cluster rule. */
  strictKills: number;
  social: {
    organic: number;
    shill: number;
    mixed: number;
    thin: number;
    other: number;
  };
  challenger: {
    clear: number;
    reduce: number;
    kill: number;
    /** reduce or kill with a numeric analystScore at or above 70. */
    cutsAnalystWouldPass: number;
    /** reduce or kill whose analystScore is missing or not a number. */
    cutsAnalystUnknown: number;
  };
}

/**
 * Counts a journal dump for an operator review.
 * A missing analyst score stays unknown. This does not approve, size, or write a book.
 */
export function reviewJournal(text: string): JournalReview {
  const review = emptyReview();
  const clusterScores: number[] = [];

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let parsed: { type?: unknown; payload?: unknown };
    try {
      parsed = JSON.parse(line) as { type?: unknown; payload?: unknown };
    } catch {
      continue;
    }
    if (typeof parsed.type !== 'string') continue;
    const payload = asRecord(parsed.payload);

    if (parsed.type === 'cluster') {
      review.cluster.count += 1;
      if (payload && isFiniteNumber(payload.score)) clusterScores.push(payload.score);
    } else if (parsed.type === 'bundle-watch') {
      review.bundleWatch += 1;
    } else if (parsed.type === 'filter' && isStrictKill(payload)) {
      review.strictKills += 1;
    } else if (parsed.type === 'social') {
      countSocial(review, payload?.label);
    } else if (parsed.type === 'challenger') {
      countChallenger(review, payload);
    }
  }

  review.cluster.scores = summarizeScores(clusterScores);
  return review;
}

/** Short text report. It only restates the counts. */
export function formatJournalReview(review: JournalReview): string {
  const lines = [`cluster ${review.cluster.count}`];
  const scores = review.cluster.scores;
  if (scores) {
    lines.push(`scores min ${scores.min} max ${scores.max} average ${scores.average}`);
    const histogram = Object.entries(scores.histogram)
      .map(([bucket, count]) => `${bucket} ${count}`)
      .join(', ');
    lines.push(`histogram ${histogram}`);
  } else {
    lines.push('scores none');
  }
  lines.push(`bundle-watch ${review.bundleWatch}`);
  lines.push(`strict bundle_cluster kills ${review.strictKills}`);
  const social = review.social;
  lines.push(
    `social organic ${social.organic} shill ${social.shill} mixed ${social.mixed} thin ${social.thin} other ${social.other}`,
  );
  const challenger = review.challenger;
  lines.push(`challenger clear ${challenger.clear} reduce ${challenger.reduce} kill ${challenger.kill}`);
  lines.push(`cuts analyst would still pass (>= ${ANALYST_PASS_SCORE}) ${challenger.cutsAnalystWouldPass}`);
  lines.push(`cuts analyst score unknown ${challenger.cutsAnalystUnknown}`);
  return lines.join('\n');
}

function emptyReview(): JournalReview {
  return {
    cluster: { count: 0, scores: null },
    bundleWatch: 0,
    strictKills: 0,
    social: { organic: 0, shill: 0, mixed: 0, thin: 0, other: 0 },
    challenger: {
      clear: 0,
      reduce: 0,
      kill: 0,
      cutsAnalystWouldPass: 0,
      cutsAnalystUnknown: 0,
    },
  };
}

function isStrictKill(payload: Record<string, unknown> | undefined): boolean {
  if (!payload || payload.decision !== 'kill' || !Array.isArray(payload.failures)) return false;
  return payload.failures.some((failure) => asRecord(failure)?.rule === 'bundle_cluster');
}

function countSocial(review: JournalReview, label: unknown): void {
  if (label === 'organic' || label === 'shill' || label === 'mixed' || label === 'thin') {
    review.social[label] += 1;
  } else {
    review.social.other += 1;
  }
}

function countChallenger(review: JournalReview, payload: Record<string, unknown> | undefined): void {
  const action = payload?.action;
  if (action === 'clear' || action === 'reduce' || action === 'kill') review.challenger[action] += 1;
  if (action !== 'reduce' && action !== 'kill') return;
  const analystScore = payload?.analystScore;
  // A string or other non-number is not parsed. Guessing would invent a pass.
  if (!isFiniteNumber(analystScore)) {
    review.challenger.cutsAnalystUnknown += 1;
    return;
  }
  if (analystScore >= ANALYST_PASS_SCORE) review.challenger.cutsAnalystWouldPass += 1;
}

function summarizeScores(scores: readonly number[]): ClusterScoreSummary | null {
  const first = scores[0];
  if (first === undefined) return null;
  let min = first;
  let max = first;
  let sum = 0;
  const counts = new Map<string, number>();
  for (const score of scores) {
    if (score < min) min = score;
    if (score > max) max = score;
    sum += score;
    const bucket = scoreBucket(score);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  const histogram: Record<string, number> = {};
  for (const bucket of [...counts.keys()].sort((left, right) => bucketRank(left) - bucketRank(right))) {
    histogram[bucket] = counts.get(bucket) ?? 0;
  }
  return { min, max, average: round(sum / scores.length, 2), histogram };
}

function scoreBucket(score: number): string {
  if (score < 0) return '<0';
  if (score > 100) return '>100';
  if (score === 100) return '100';
  const start = Math.floor(score / 10) * 10;
  return `${start}-${start + 9}`;
}

function bucketRank(bucket: string): number {
  if (bucket === '<0') return -1;
  if (bucket === '>100') return 101;
  if (bucket === '100') return 100;
  const start = Number(bucket.slice(0, bucket.indexOf('-')));
  return Number.isFinite(start) ? start : 0;
}
