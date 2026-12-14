import type { JsonClient } from '../net/http.js';
import { asRecord, str } from '../util.js';

export interface SocialPost {
  text: string;
}

/**
 * Recent public posts for a mint. The bearer token stays in the header.
 * An empty list means the search ran and found nothing. It is not a kill.
 */
export async function searchRecentPosts(http: JsonClient, bearer: string, mint: string): Promise<SocialPost[]> {
  const url = new URL('https://api.x.com/2/tweets/search/recent');
  url.searchParams.set('query', mint);
  url.searchParams.set('max_results', '10');
  const body = await http.getJson(url.toString(), { authorization: `Bearer ${bearer}` });
  const data = asRecord(body)?.data;
  if (!Array.isArray(data)) return [];
  const posts: SocialPost[] = [];
  for (const item of data) {
    const text = str(asRecord(item)?.text);
    if (text) posts.push({ text });
  }
  return posts;
}

/** Paid language scores 10. Any other real post scores 40. No posts stay unknown. */
export function socialScoreFromPosts(posts: readonly SocialPost[]): number | undefined {
  if (posts.length === 0) return undefined;
  if (posts.some((post) => /paid|kol|\bad\b|sponsored/i.test(post.text))) return 10;
  return 40;
}
