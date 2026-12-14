import type { SourceBreaker } from '../sources/breaker.js';
import { discoverAll, type MarketSource } from '../sources/index.js';
import type { ScoutReport } from '../types.js';

/**
 * Discovery only. This function cannot score a mint or approve an order.
 * Deduping by mint is bookkeeping, not a ranking.
 */
export async function scout(
  sources: MarketSource[],
  limit: number,
  runId: string,
  breaker?: SourceBreaker,
  now?: number,
): Promise<ScoutReport> {
  const found = await discoverAll(sources, limit, breaker, now);
  return { agent: 'scout', runId, discovered: found.candidates, errors: found.errors, timings: found.timings };
}
