export interface SlotBundle {
  pct: number;
  slot: number;
  count: number;
  total: number;
}

/**
 * Launch-window heuristic: of the recent signatures, how many share the oldest slot.
 * Busy later slots are ignored. Unknown age, or a coin older than 30 minutes, returns nothing
 * so a quiet reading cannot lower a holder-based bundle figure.
 */
export function earlySlotBundle(slots: readonly number[], ageSec: number | undefined): SlotBundle | undefined {
  if (ageSec === undefined || ageSec > 1_800 || slots.length < 8) return undefined;
  const counts = new Map<number, number>();
  let oldest = slots[0];
  if (oldest === undefined) return undefined;
  for (const slot of slots) {
    counts.set(slot, (counts.get(slot) ?? 0) + 1);
    if (slot < oldest) oldest = slot;
  }
  const count = counts.get(oldest) ?? 0;
  if (count < 6) return undefined;
  const pct = (count / slots.length) * 100;
  if (pct < 40) return undefined;
  return { pct, slot: oldest, count, total: slots.length };
}
