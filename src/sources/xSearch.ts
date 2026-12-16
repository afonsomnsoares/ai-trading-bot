import type { JsonClient } from '../net/http.js';
import { asRecord, num, str } from '../util.js';

export interface SocialPost {
  text: string;
  authorId?: string;
  /** Age of the account in days, when the user object included a creation time. */
  accountAgeDays?: number;
  followers?: number;
  likes?: number;
  reposts?: number;
  createdAtMs?: number;
}

/**
 * Recent public posts for a mint. The bearer token stays in the header.
 * An empty list means the search ran and found nothing. It is not a kill.
 */
export async function searchRecentPosts(
  http: JsonClient,
  bearer: string,
  mint: string,
  withUsers = false,
): Promise<SocialPost[]> {
  const url = new URL('https://api.x.com/2/tweets/search/recent');
  url.searchParams.set('query', mint);
  url.searchParams.set('max_results', '10');
  if (withUsers) {
    url.searchParams.set('tweet.fields', 'created_at,public_metrics,author_id');
    url.searchParams.set('expansions', 'author_id');
    url.searchParams.set('user.fields', 'created_at,public_metrics');
  }
  const body = await http.getJson(url.toString(), { authorization: `Bearer ${bearer}` });
  const root = asRecord(body);
  const data = root?.data;
  if (!Array.isArray(data)) return [];
  const users = new Map<string, { createdAtMs?: number; followers?: number }>();
  const includes = asRecord(root?.includes);
  if (Array.isArray(includes?.users)) {
    for (const user of includes.users) {
      const row = asRecord(user);
      const id = str(row?.id);
      if (!id) continue;
      const created = str(row?.created_at);
      const metrics = asRecord(row?.public_metrics);
      users.set(id, {
        createdAtMs: created ? Date.parse(created) : undefined,
        followers: num(metrics?.followers_count),
      });
    }
  }
  const posts: SocialPost[] = [];
  for (const item of data) {
    const row = asRecord(item);
    const text = str(row?.text);
    if (!text) continue;
    const authorId = str(row?.author_id);
    const user = authorId ? users.get(authorId) : undefined;
    const metrics = asRecord(row?.public_metrics);
    const createdAtMs = str(row?.created_at) ? Date.parse(str(row?.created_at) ?? '') : undefined;
    const accountAgeDays =
      user?.createdAtMs !== undefined && Number.isFinite(user.createdAtMs)
        ? Math.max(0, (Date.now() - user.createdAtMs) / 86_400_000)
        : undefined;
    posts.push({
      text,
      authorId,
      accountAgeDays,
      followers: user?.followers,
      likes: num(metrics?.like_count),
      reposts: num(metrics?.retweet_count),
      createdAtMs: createdAtMs !== undefined && Number.isFinite(createdAtMs) ? createdAtMs : undefined,
    });
  }
  return posts;
}

let lastSearchAt = 0;
const SEARCH_GAP_MS = 350;

/**
 * Mint, ticker, and name. One failed query does not throw away the others.
 * An empty list is unknown. It is not a kill and it is not an approval.
 */
export async function searchMintNarrative(
  http: JsonClient,
  bearer: string,
  query: { mint: string; symbol?: string; name?: string },
  now: () => number = Date.now,
): Promise<SocialPost[]> {
  const queries = [...new Set([query.mint, query.symbol ? `$${query.symbol}` : '', query.name ?? ''].filter((item) => item.length > 0))].slice(
    0,
    3,
  );
  const posts: SocialPost[] = [];
  for (const text of queries) {
    const wait = SEARCH_GAP_MS - (now() - lastSearchAt);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastSearchAt = now();
    try {
      posts.push(...(await searchRecentPosts(http, bearer, text, true)));
    } catch {
      // A failed query leaves the score unknown unless another query returned posts.
    }
  }
  const seen = new Set<string>();
  return posts.filter((post) => {
    const key = `${post.authorId ?? ''}:${post.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Paid language scores 10. Any other real post scores 40. No posts stay unknown. */
export function socialScoreFromPosts(posts: readonly SocialPost[]): number | undefined {
  if (posts.length === 0) return undefined;
  if (posts.some((post) => /paid|kol|\bad\b|sponsored/i.test(post.text))) return 10;
  return 40;
}
