import { round } from '../util.js';

/**
 * Percent of this sample that shares the oldest slot.
 * Needs at least 4 slots. This is not bundle percent and does not use bundle thresholds.
 */
export function block0SniperPct(slots: readonly number[]): number | undefined {
  if (slots.length < 4) return undefined;
  let oldest = slots[0];
  if (oldest === undefined) return undefined;
  for (const slot of slots) {
    if (slot < oldest) oldest = slot;
  }
  let count = 0;
  for (const slot of slots) {
    if (slot === oldest) count += 1;
  }
  return round((count / slots.length) * 100, 2);
}
