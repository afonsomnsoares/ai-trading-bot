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

export interface FlowPoint {
  slot: number;
  /** Fee payer when a parsed transaction was available. Absent means the point is only a slot. */
  signer?: string;
}

/**
 * Largest share of early flow sitting in one slot, or in that slot plus the next one.
 * Distinct wallets are used when at least two signers are present. Otherwise each point counts once.
 * A coin older than 60 minutes returns nothing. This can only be used to raise a bundle figure.
 */
export function correlatedBundle(points: readonly FlowPoint[], ageSec: number | undefined): SlotBundle | undefined {
  if (ageSec === undefined || ageSec > 3_600 || points.length < 8) return undefined;
  const signers = new Set(points.map((point) => point.signer).filter((signer): signer is string => Boolean(signer)));
  const useWallets = signers.size >= 2;
  const total = useWallets ? signers.size : points.length;
  if (total < 8) return undefined;
  const slots = [...new Set(points.map((point) => point.slot))].sort((left, right) => left - right);
  let best: SlotBundle | undefined;
  for (const slot of slots) {
    const windows = [[slot], [slot, slot + 1]];
    for (const window of windows) {
      const members = points.filter((point) => window.includes(point.slot));
      const count = useWallets
        ? new Set(members.map((point) => point.signer).filter((signer): signer is string => Boolean(signer))).size
        : members.length;
      if (count < 6) continue;
      const pct = (count / total) * 100;
      if (pct < 40) continue;
      if (!best || pct > best.pct) best = { pct, slot, count, total };
    }
  }
  return best;
}

/** The cluster only counts when it is stricter than the figure already on the snapshot. */
export function higherBundle(current: number | undefined, next: SlotBundle | undefined): SlotBundle | undefined {
  if (!next) return undefined;
  if (current !== undefined && next.pct <= current) return undefined;
  return next;
}
