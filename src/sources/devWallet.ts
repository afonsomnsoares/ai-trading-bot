import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { round } from '../util.js';

/**
 * Dev balance as a percent of supply, to 2 decimals.
 * A missing raw amount or a zero supply is unknown, not zero.
 */
export function devHoldPct(devBalanceRaw: string | undefined, supplyRaw: string | undefined): number | undefined {
  if (devBalanceRaw === undefined || supplyRaw === undefined) return undefined;
  let balance: bigint;
  let supply: bigint;
  try {
    balance = BigInt(devBalanceRaw);
    supply = BigInt(supplyRaw);
  } catch {
    return undefined;
  }
  if (supply <= 0n || balance < 0n) return undefined;
  const numerator = balance * 10_000n;
  const whole = numerator / supply;
  const remainder = numerator % supply;
  const rounded = remainder * 2n >= supply ? whole + 1n : whole;
  return round(Number(rounded) / 100, 2);
}

/**
 * Percent of the first observed dev balance that is no longer there.
 * A missing figure is unknown. A balance that did not fall is 0, which is not a penalty.
 */
export function devSoldPct(firstRaw: string | undefined, latestRaw: string | undefined): number | undefined {
  if (firstRaw === undefined || latestRaw === undefined) return undefined;
  let first: bigint;
  let latest: bigint;
  try {
    first = BigInt(firstRaw);
    latest = BigInt(latestRaw);
  } catch {
    return undefined;
  }
  if (first <= 0n || latest < 0n) return undefined;
  if (latest >= first) return 0;
  const numerator = (first - latest) * 10_000n;
  const whole = numerator / first;
  const remainder = numerator % first;
  const rounded = remainder * 2n >= first ? whole + 1n : whole;
  return round(Number(rounded) / 100, 2);
}

export interface DevBalanceSample {
  wallet: string;
  firstRaw: string;
  latestRaw: string;
  at: number;
}

/** Remembers the first dev balance per mint so a later drop can be scored without another launch lookup. */
export class MemoryDevBook {
  private readonly rows = new Map<string, DevBalanceSample>();

  constructor(initial?: Record<string, DevBalanceSample>) {
    if (!initial) return;
    for (const [mint, row] of Object.entries(initial)) this.rows.set(mint, row);
  }

  get(mint: string): DevBalanceSample | undefined {
    return this.rows.get(mint);
  }

  fresh(mint: string, wallet: string, now: number, cacheMs: number): DevBalanceSample | undefined {
    const row = this.rows.get(mint);
    if (!row || row.wallet !== wallet) return undefined;
    if (now - row.at > cacheMs) return undefined;
    return row;
  }

  /** Keeps the first raw balance. Later readings update only the latest figure. */
  observe(mint: string, wallet: string, raw: string, at: number): number | undefined {
    const existing = this.rows.get(mint);
    if (!existing || existing.wallet !== wallet) {
      this.rows.set(mint, { wallet, firstRaw: raw, latestRaw: raw, at });
      return devSoldPct(raw, raw);
    }
    existing.latestRaw = raw;
    existing.at = at;
    return devSoldPct(existing.firstRaw, raw);
  }

  toJSON(): Record<string, DevBalanceSample> {
    return Object.fromEntries(this.rows);
  }
}

export async function loadDevBook(file: string): Promise<MemoryDevBook> {
  try {
    const text = await readFile(file, 'utf8');
    const parsed = JSON.parse(text) as Record<string, DevBalanceSample>;
    return new MemoryDevBook(parsed);
  } catch {
    return new MemoryDevBook();
  }
}

export async function saveDevBook(file: string, book: MemoryDevBook): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(book.toJSON(), null, 2));
}
