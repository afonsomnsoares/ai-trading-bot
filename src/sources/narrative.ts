import type { SocialPost } from './xSearch.js';

export interface NarrativeReading {
  score: number;
  label: 'organic' | 'shill' | 'mixed' | 'thin';
  theme: string | undefined;
  note: string;
  breakdown: {
    posts: number;
    newAccountShare: number | null;
    duplicateClusters: number;
    /** Mean age of posts that reported one. Null when every age is missing. */
    averageAccountAgeDays: number | null;
    engagement: number | null;
    startedBeforeLiquidity: boolean | null;
  };
}

export interface SocialJournalPayload {
  mint: string;
  symbol: string;
  label: NarrativeReading['label'];
  score: number;
  breakdown: {
    posts: number;
    newAccountShare: number | null;
    duplicateClusters: number;
    averageAccountAgeDays: number | null;
  };
}

/** The social line for a reading that actually scored. Fewer than 3 posts never reach this. */
export function socialJournalPayload(mint: string, symbol: string, reading: NarrativeReading): SocialJournalPayload {
  return {
    mint,
    symbol,
    label: reading.label,
    score: reading.score,
    breakdown: {
      posts: reading.breakdown.posts,
      newAccountShare: reading.breakdown.newAccountShare,
      duplicateClusters: reading.breakdown.duplicateClusters,
      averageAccountAgeDays: reading.breakdown.averageAccountAgeDays,
    },
  };
}

const THEMES: Array<[string, RegExp]> = [
  ['ai agents', /\bai\b|\bagents?\b/i],
  ['animal coins', /\bdog\b|\bcat\b|\bfrog\b|\banimal\b/i],
  ['politics', /\btrump\b|\belection\b|\bpolitic/i],
];

/**
 * Distinguishes a copied shill from varied posts by older accounts.
 * Fewer than 3 posts stays unknown so the simple 10/40 scorer can still run.
 * This never approves a buy and never kills by itself.
 */
export function narrativeFromPosts(
  posts: readonly SocialPost[],
  liquidityAtMs?: number,
): NarrativeReading | undefined {
  const usable = posts.filter((post) => post.text.trim().length > 0);
  if (usable.length < 3) return undefined;
  const texts = usable.map((post) => post.text.trim().toLowerCase());
  const duplicateClusters = countDuplicateClusters(texts);
  const repeated = mostCommonCount(texts);
  const sameText = duplicateClusters >= 1 && repeated >= Math.min(8, texts.length);
  const ages = usable.map((post) => post.accountAgeDays).filter((age): age is number => typeof age === 'number');
  const newAccountShare = ages.length === 0 ? null : ages.filter((age) => age < 14).length / ages.length;
  const averageAccountAgeDays = averageAccountAge(ages);
  const engagement = engagementRatio(usable);
  const first = earliest(usable);
  const startedBeforeLiquidity =
    liquidityAtMs !== undefined && first !== undefined ? first < liquidityAtMs : null;
  const theme = themeOf(usable.map((post) => post.text).join('\n'));
  const shill =
    (newAccountShare !== null && newAccountShare >= 0.7 && sameText) ||
    (usable.length >= 8 && sameText && (engagement === null || engagement < 0.05));
  const organic =
    !shill &&
    newAccountShare !== null &&
    newAccountShare < 0.3 &&
    !sameText &&
    (engagement === null || engagement >= 0.05) &&
    usable.length >= 4;
  let score = shill || sameText ? (shill ? 12 : 28) : organic ? 78 : 55;
  if (startedBeforeLiquidity === true && organic) score = Math.min(100, score + 5);
  if (startedBeforeLiquidity === false && shill) score = Math.max(0, score - 4);
  const label: NarrativeReading['label'] = shill || sameText ? 'shill' : organic ? 'organic' : 'mixed';
  const note = [
    `${label} narrative`,
    `${usable.length} posts`,
    `duplicate clusters ${duplicateClusters}`,
    `new accounts ${newAccountShare === null ? 'unknown' : `${Math.round(newAccountShare * 100)}%`}`,
    agePhrase(averageAccountAgeDays),
    `engagement ${engagement === null ? 'unknown' : engagement.toFixed(2)}`,
    theme ? `theme ${theme}` : '',
  ]
    .filter((part) => part.length > 0)
    .join('; ');
  return {
    score,
    label,
    theme,
    note,
    breakdown: {
      posts: usable.length,
      newAccountShare,
      duplicateClusters,
      averageAccountAgeDays,
      engagement,
      startedBeforeLiquidity,
    },
  };
}

export function themeOf(text: string): string | undefined {
  for (const [name, pattern] of THEMES) {
    if (pattern.test(text)) return name;
  }
  return undefined;
}

export interface ThemeHit {
  mint?: string;
  symbol: string;
  theme: string;
}

/** A theme shared by three symbols is a watch, even when no single mint is the subject. */
export function narrativeWatch(hits: readonly ThemeHit[]): { theme: string; symbols: string[]; note: string } | undefined {
  const byTheme = new Map<string, Set<string>>();
  for (const hit of hits) {
    const set = byTheme.get(hit.theme) ?? new Set<string>();
    set.add(hit.symbol);
    byTheme.set(hit.theme, set);
  }
  let best: { theme: string; symbols: string[] } | undefined;
  for (const [theme, symbols] of byTheme) {
    if (symbols.size < 3) continue;
    if (!best || symbols.size > best.symbols.length) best = { theme, symbols: [...symbols] };
  }
  if (!best) return undefined;
  return {
    theme: best.theme,
    symbols: best.symbols,
    note: `narrative watch: ${best.theme} is showing up on ${best.symbols.join(', ')}. This is not a buy.`,
  };
}

/** Capital left one theme and showed up on another. Neither side is an approval. */
export function detectRotation(
  previous: readonly string[],
  current: readonly string[],
): { from: string; to: string; note: string } | undefined {
  const before = new Set(previous);
  const after = new Set(current);
  const left = [...before].find((theme) => !after.has(theme));
  const arrived = [...after].find((theme) => !before.has(theme));
  if (!left || !arrived) return undefined;
  return {
    from: left,
    to: arrived,
    note: `theme rotation: ${left} dropped out and ${arrived} showed up. This is not a buy.`,
  };
}

function averageAccountAge(ages: readonly number[]): number | null {
  if (ages.length === 0) return null;
  const total = ages.reduce((sum, age) => sum + age, 0);
  return Math.round((total / ages.length) * 10) / 10;
}

function agePhrase(days: number | null): string {
  if (days === null) return 'average account age unknown';
  return `average account age ${days} ${days === 1 ? 'day' : 'days'}`;
}

function countDuplicateClusters(texts: string[]): number {
  const counts = new Map<string, number>();
  for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1);
  let clusters = 0;
  for (const count of counts.values()) {
    if (count >= 3) clusters += 1;
  }
  return clusters;
}

function mostCommonCount(texts: string[]): number {
  const counts = new Map<string, number>();
  let best = 0;
  for (const text of texts) {
    const count = (counts.get(text) ?? 0) + 1;
    counts.set(text, count);
    if (count > best) best = count;
  }
  return best;
}

function engagementRatio(posts: readonly SocialPost[]): number | null {
  const scored = posts.filter((post) => typeof post.followers === 'number' && post.followers > 0);
  if (scored.length === 0) return null;
  const total = scored.reduce((sum, post) => {
    const likes = post.likes ?? 0;
    const reposts = post.reposts ?? 0;
    return sum + (likes + reposts) / (post.followers ?? 1);
  }, 0);
  return total / scored.length;
}

function earliest(posts: readonly SocialPost[]): number | undefined {
  const times = posts.map((post) => post.createdAtMs).filter((value): value is number => typeof value === 'number');
  if (times.length === 0) return undefined;
  return Math.min(...times);
}
