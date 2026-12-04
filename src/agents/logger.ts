import type { Journal } from '../journal.js';

/** The logger records. It does not score, size, or send. */
export async function record(
  journal: Journal,
  runId: string,
  now: number,
  type: string,
  payload: unknown,
): Promise<void> {
  await journal.write({ at: new Date(now).toISOString(), runId, type, payload });
}
