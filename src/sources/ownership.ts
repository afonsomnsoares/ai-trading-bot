import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FlowPoint } from './bundle.js';

export interface WalletTrace {
  wallet: string;
  slot: number;
  /** Present when it is not the trading wallet itself. */
  feePayer?: string;
  /** Wallet that funded this one, when a transfer was read. */
  fundedBy?: string;
  /** Other wallet in a direct transfer. */
  counterparty?: string;
}

/** What tied the wallets together. `none` means the sample did not link. */
export type ClusterLink = 'fee payer' | 'funding' | 'transfer' | 'timing' | 'none';

export interface OwnershipCluster {
  score: number;
  wallets: string[];
  /**
   * Wallets in the linked group. Zero when nothing linked.
   * Absent only on a row scored before this field existed.
   */
  walletCount?: number;
  /**
   * How the group was linked.
   * Absent only on a row scored before this field existed.
   */
  link?: ClusterLink;
  sample: number;
  sharePct: number;
  suspicious: boolean;
  reason: string;
}

export interface ClusterJournalPayload {
  mint: string;
  symbol: string;
  score: number;
  walletCount: number;
  link: ClusterLink;
  sample: number;
  reason: string;
}

/** The cluster line a person can read without opening the scorer. */
export function clusterJournalPayload(
  mint: string,
  symbol: string,
  cluster: {
    score: number;
    walletCount?: number;
    link?: ClusterLink;
    sample?: number;
    reason?: string;
    wallets?: readonly string[];
  },
): ClusterJournalPayload {
  const walletCount = cluster.walletCount ?? cluster.wallets?.length ?? 0;
  return {
    mint,
    symbol,
    score: cluster.score,
    walletCount,
    link: cluster.link ?? 'none',
    sample: cluster.sample ?? walletCount,
    reason: cluster.reason ?? '',
  };
}

/** One signature list, one parsed batch, and two calls per funding lookup. */
export function bundleRpcCost(sample: number, parse: number, fundingLookups: number): number {
  const parsed = parse > 0 ? 1 : 0;
  return 1 + parsed + Math.max(0, fundingLookups) * 2;
}

/**
 * Links wallets that do not need to share a fee payer.
 * A shared funder, a transfer between them, or both, can form one actor.
 * The score is a confidence figure, not proof of common ownership.
 * Fewer than 4 traces, or a coin older than 60 minutes, stays unknown.
 */
export function scoreOwnershipCluster(
  traces: readonly WalletTrace[],
  ageSec: number | undefined,
): OwnershipCluster | undefined {
  if (ageSec === undefined || ageSec > 3_600) return undefined;
  const rows = traces.filter((row) => row.wallet.length > 0);
  if (rows.length < 4) return undefined;

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root) ?? root;
    parent.set(id, root);
    return root;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };
  for (const row of rows) parent.set(row.wallet, find(row.wallet));

  const byFee = new Map<string, string[]>();
  const byFund = new Map<string, string[]>();
  for (const row of rows) {
    if (row.feePayer && row.feePayer !== row.wallet) pushGroup(byFee, row.feePayer, row.wallet);
    if (row.fundedBy && row.fundedBy !== row.wallet) pushGroup(byFund, row.fundedBy, row.wallet);
    if (row.counterparty && row.counterparty !== row.wallet) union(row.wallet, row.counterparty);
  }
  for (const group of byFee.values()) linkGroup(group, union);
  for (const group of byFund.values()) linkGroup(group, union);

  const members = new Map<string, Set<string>>();
  for (const row of rows) {
    const root = find(row.wallet);
    const set = members.get(root) ?? new Set<string>();
    set.add(row.wallet);
    members.set(root, set);
  }
  let best: string[] = [];
  for (const set of members.values()) {
    if (set.size > best.length) best = [...set];
  }
  const sample = new Set(rows.map((row) => row.wallet)).size;
  if (best.length < 2) return quiet(sample);

  const bestSet = new Set(best);
  const clustered = rows.filter((row) => bestSet.has(row.wallet));
  const funder = dominant(clustered.map((row) => row.fundedBy).filter((value): value is string => Boolean(value)));
  const payer = dominant(
    clustered.map((row) => row.feePayer).filter((value): value is string => Boolean(value && value !== clustered[0]?.wallet)),
  );
  const transfers = clustered.filter((row) => row.counterparty && bestSet.has(row.counterparty)).length;
  const tight = shareInWindow(clustered.map((row) => row.slot)) >= 0.7;

  let score = best.length >= 8 && best.length <= 15 ? 50 : best.length > 15 ? 40 : Math.round((best.length / 8) * 20);
  if (funder.count >= 8) score += 25;
  else if (funder.count >= 4) score += 15;
  if (transfers >= 3) score += 15;
  if (tight && best.length >= 8) score += 10;
  // A shared fee payer alone is the older slot rule. Do not let it look like an ownership find.
  if (payer.count >= best.length && funder.count < 4 && transfers < 3) score = Math.min(score, 45);
  score = Math.max(0, Math.min(100, score));

  const sharePct = roundPct((best.length / sample) * 100);
  const suspicious = best.length >= 8 && best.length <= 20 && score >= 60;
  const link: ClusterLink =
    funder.count >= 4 ? 'funding' : transfers >= 3 ? 'transfer' : payer.count >= 4 ? 'fee payer' : 'timing';
  const linkedBy =
    link === 'funding'
      ? 'a common funding source'
      : link === 'transfer'
        ? 'transfers between the wallets'
        : link === 'fee payer'
          ? 'a shared fee payer'
          : 'timing only';
  const reason =
    score >= 40
      ? `cluster score ${score}: ${best.length} wallets in a sample of ${sample} linked by ${linkedBy}. Not proof of common ownership.`
      : `cluster score ${score}: no linked group large enough to treat as one actor.`;
  return { score, wallets: best, walletCount: best.length, link, sample, sharePct, suspicious, reason };
}

export function tracesFromFlow(flow: readonly FlowPoint[]): WalletTrace[] {
  return flow
    .filter((point) => point.signer)
    .map((point) => ({
      wallet: point.signer ?? '',
      slot: point.slot,
      feePayer: point.feePayer,
      fundedBy: point.fundedBy,
      counterparty: point.counterparty,
    }));
}

export class ClusterMemory {
  private readonly rows = new Map<string, { at: number; cluster: OwnershipCluster }>();

  get(mint: string, now: number, ttlMs: number): OwnershipCluster | undefined {
    const row = this.rows.get(mint);
    if (!row) return undefined;
    if (now - row.at > ttlMs) {
      this.rows.delete(mint);
      return undefined;
    }
    return row.cluster;
  }

  remember(mint: string, cluster: OwnershipCluster, now: number): void {
    const current = this.rows.get(mint);
    if (current && current.cluster.score > cluster.score) return;
    this.rows.set(mint, { at: now, cluster });
  }

  entries(): Array<{ mint: string; at: number; cluster: OwnershipCluster }> {
    return [...this.rows.entries()].map(([mint, row]) => ({ mint, at: row.at, cluster: row.cluster }));
  }
}

export async function loadClusterBook(file: string): Promise<ClusterMemory> {
  const book = new ClusterMemory();
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return book;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return book;
  }
  const rows = Array.isArray(parsed) ? parsed : [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const item = row as { mint?: string; at?: number; cluster?: OwnershipCluster };
    if (!item.mint || !item.cluster || typeof item.at !== 'number') continue;
    book.remember(item.mint, item.cluster, item.at);
  }
  return book;
}

export async function saveClusterBook(file: string, book: ClusterMemory): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(book.entries()), 'utf8');
}

function quiet(sample: number): OwnershipCluster {
  return {
    score: 0,
    wallets: [],
    walletCount: 0,
    link: 'none',
    sample,
    sharePct: 0,
    suspicious: false,
    reason: `cluster score 0: ${sample} wallets in the sample did not link.`,
  };
}

function pushGroup(groups: Map<string, string[]>, key: string, wallet: string): void {
  const list = groups.get(key) ?? [];
  if (!list.includes(wallet)) list.push(wallet);
  groups.set(key, list);
}

function linkGroup(group: string[], union: (left: string, right: string) => void): void {
  const first = group[0];
  if (!first) return;
  for (const wallet of group.slice(1)) union(first, wallet);
}

function dominant(values: string[]): { value: string; count: number } {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let value = '';
  let count = 0;
  for (const [key, seen] of counts) {
    if (seen > count) {
      value = key;
      count = seen;
    }
  }
  return { value, count };
}

function shareInWindow(slots: number[]): number {
  if (slots.length === 0) return 0;
  const sorted = [...slots].sort((left, right) => left - right);
  let best = 1;
  for (let start = 0; start < sorted.length; start += 1) {
    let end = start;
    while (end + 1 < sorted.length && (sorted[end + 1] ?? 0) - (sorted[start] ?? 0) <= 5) end += 1;
    best = Math.max(best, end - start + 1);
  }
  return best / sorted.length;
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}
