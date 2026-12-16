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
  /** Set when a shared payer is known and is not the signer. */
  feePayer?: string;
  /** Wallet that sent funds to the signer, when that transfer was read. */
  fundedBy?: string;
  /** The other side of a transfer between two sample wallets. */
  counterparty?: string;
}

/** Nearby slots counted as one cluster. Five slots is about two seconds. */
const NEAR_SLOTS = 5;

/**
 * What a cluster figure is not. The filter still fails closed when no figure can be computed.
 * These limits stay true after the small-wallet count: the sample is not proof of common ownership.
 */
export const BUNDLE_LIMITS = [
  'The figure is a share of at most 12 recent signatures, not a share of supply. A configured sample can read more, and it still cannot exceed 40.',
  'Only the first 60 minutes are read. Older coins are not re-clustered.',
  'A window is one slot, the next slot, or five adjacent slots. A wider bundle is invisible.',
  'Distinct wallets are fee payers in that sample. Wallets that did not trade there are not counted.',
  'The cluster can raise a largest-holder figure. It cannot lower one.',
  'require-source-field fills a missing source field from this sample. Fewer than 4 points stays unknown and is a kill.',
] as const;

/**
 * Largest share of early flow in one slot, the next slot, or a five-slot burst.
 * Distinct fee payers are counted when at least two signers are present. Otherwise each point counts once.
 * Six or more wallets and at least 40 percent of the sample can raise a bundle figure.
 * A coin older than 60 minutes returns nothing.
 */
export function correlatedBundle(points: readonly FlowPoint[], ageSec: number | undefined): SlotBundle | undefined {
  if (ageSec === undefined || ageSec > 3_600 || points.length < 4) return undefined;
  const signers = distinctSigners(points);
  if (signers.size < 2 && points.length < 8) return undefined;
  return bestWindow(points, signers, 6, 40);
}

/**
 * Same windows as the raise rule, with a lower bar, so a missing source field can be filled.
 * Four points are enough. There is no 40 percent gate. A coin older than 60 minutes returns nothing.
 */
export function measuredBundle(points: readonly FlowPoint[], ageSec: number | undefined): SlotBundle | undefined {
  if (ageSec === undefined || ageSec > 3_600 || points.length < 4) return undefined;
  return bestWindow(points, distinctSigners(points), 4, 0);
}

function distinctSigners(points: readonly FlowPoint[]): Set<string> {
  return new Set(points.map((point) => point.signer).filter((signer): signer is string => Boolean(signer)));
}

function bestWindow(
  points: readonly FlowPoint[],
  signers: Set<string>,
  minCount: number,
  minPct: number,
): SlotBundle | undefined {
  const useWallets = signers.size >= 2;
  const total = useWallets ? signers.size : points.length;
  if (total < minCount) return undefined;
  const slots = [...new Set(points.map((point) => point.slot))].sort((left, right) => left - right);
  let best: SlotBundle | undefined;
  for (const slot of slots) {
    const windows = [span(slot, 1), span(slot, 2), span(slot, NEAR_SLOTS)];
    for (const window of windows) {
      const members = points.filter((point) => window.includes(point.slot));
      const count = useWallets
        ? new Set(members.map((point) => point.signer).filter((signer): signer is string => Boolean(signer))).size
        : members.length;
      if (count < minCount) continue;
      const pct = (count / total) * 100;
      if (pct < minPct) continue;
      if (!best || pct > best.pct) best = { pct, slot, count, total };
    }
  }
  return best;
}

function span(slot: number, width: number): number[] {
  return Array.from({ length: width }, (_unused, index) => slot + index);
}

/** The cluster only counts when it is stricter than the figure already on the snapshot. */
export function higherBundle(current: number | undefined, next: SlotBundle | undefined): SlotBundle | undefined {
  if (!next) return undefined;
  if (current !== undefined && next.pct <= current) return undefined;
  return next;
}
