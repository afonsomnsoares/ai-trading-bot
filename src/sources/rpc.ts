import { Connection, PublicKey } from '@solana/web3.js';
import { looksLikeAddress } from '../util.js';

export const BURN_ADDRESSES = new Set(['1nc1nerator11111111111111111111111111111111']);

export interface MintAccountFacts {
  mintAuthority: string | null | undefined;
  freezeAuthority: string | null | undefined;
  supplyRaw: string | undefined;
  decimals: number | undefined;
}

export interface HolderFacts {
  top10HolderPct: number | undefined;
  largestHolderPct: number | undefined;
  topHolderOwners: string[] | undefined;
  holderSample: number | undefined;
}

export function parseMintAccount(data: unknown): MintAccountFacts {
  const empty: MintAccountFacts = {
    mintAuthority: undefined,
    freezeAuthority: undefined,
    supplyRaw: undefined,
    decimals: undefined,
  };
  if (!data || typeof data !== 'object') return empty;
  const parsed = (data as { parsed?: { type?: string; info?: Record<string, unknown> } }).parsed;
  if (!parsed || parsed.type !== 'mint' || !parsed.info) return empty;
  const info = parsed.info;
  return {
    mintAuthority: info.mintAuthority === null || typeof info.mintAuthority === 'string' ? info.mintAuthority : undefined,
    freezeAuthority:
      info.freezeAuthority === null || typeof info.freezeAuthority === 'string' ? info.freezeAuthority : undefined,
    supplyRaw: typeof info.supply === 'string' ? info.supply : undefined,
    decimals: typeof info.decimals === 'number' ? info.decimals : undefined,
  };
}

export async function loadMint(connection: Connection, mint: string): Promise<MintAccountFacts> {
  if (!looksLikeAddress(mint)) {
    return { mintAuthority: undefined, freezeAuthority: undefined, supplyRaw: undefined, decimals: undefined };
  }
  const account = await connection.getParsedAccountInfo(new PublicKey(mint));
  return parseMintAccount(account.value?.data);
}

export async function loadHolders(connection: Connection, mint: string, supplyRaw: string | undefined): Promise<HolderFacts> {
  if (!looksLikeAddress(mint) || !supplyRaw) {
    return { top10HolderPct: undefined, largestHolderPct: undefined, topHolderOwners: undefined, holderSample: undefined };
  }
  const supply = BigInt(supplyRaw);
  if (supply <= 0n) {
    return { top10HolderPct: undefined, largestHolderPct: undefined, topHolderOwners: undefined, holderSample: undefined };
  }
  const largest = await connection.getTokenLargestAccounts(new PublicKey(mint));
  const rows = largest.value.slice(0, 10);
  let topRaw = 0n;
  let largestRaw = 0n;
  const addresses: PublicKey[] = [];
  for (const row of rows) {
    const amount = BigInt(row.amount);
    topRaw += amount;
    if (amount > largestRaw) largestRaw = amount;
    addresses.push(row.address);
  }
  const owners: string[] = [];
  if (addresses.length > 0) {
    const accounts = await connection.getMultipleAccountsInfo(addresses);
    for (const account of accounts) {
      if (!account || account.data.length < 64) continue;
      owners.push(new PublicKey(account.data.subarray(32, 64)).toBase58());
    }
  }
  return {
    top10HolderPct: ratioPct(topRaw, supply),
    largestHolderPct: ratioPct(largestRaw, supply),
    topHolderOwners: owners,
    holderSample: rows.length,
  };
}

export async function lpLooksBurnedOrLocked(
  connection: Connection,
  lpMint: string | undefined,
  trustedLockers: readonly string[],
): Promise<{ burnedOrLocked: boolean; evidence: string } | undefined> {
  if (!lpMint || !looksLikeAddress(lpMint)) return undefined;
  const largest = await connection.getTokenLargestAccounts(new PublicKey(lpMint));
  const top = largest.value[0];
  if (!top) return undefined;
  const account = await connection.getParsedAccountInfo(top.address);
  const data = account.value?.data as { parsed?: { info?: { owner?: string } } } | undefined;
  const owner = data?.parsed?.info?.owner;
  if (!owner) return undefined;
  if (BURN_ADDRESSES.has(owner)) return { burnedOrLocked: true, evidence: `lp owner is burn ${owner}` };
  if (trustedLockers.includes(owner)) return { burnedOrLocked: true, evidence: `lp owner is trusted locker ${owner}` };
  return { burnedOrLocked: false, evidence: `lp owner ${owner} is not burn or a trusted locker` };
}

function ratioPct(part: bigint, whole: bigint): number {
  return Number((part * 10_000n) / whole) / 100;
}

export const PUMP_PROGRAM_ID = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_INITIAL_REAL_TOKEN_RESERVES = 793_100_000_000_000n;

export interface BondingCurveFacts {
  progressPct: number;
  complete: boolean;
}

/**
 * Decodes the original 49-byte prefix of a Pump.fun bonding-curve account.
 * Later fields are ignored. A short account is unknown, not complete.
 * `complete` is not LP burn proof.
 */
export function parseBondingCurve(data: Uint8Array | undefined): BondingCurveFacts | undefined {
  if (!data || data.length < 49) return undefined;
  const real = readU64(data, 24);
  const complete = data[48] === 1;
  if (complete) return { progressPct: 100, complete: true };
  if (real >= PUMP_INITIAL_REAL_TOKEN_RESERVES) return { progressPct: 0, complete: false };
  const progressBps = ((PUMP_INITIAL_REAL_TOKEN_RESERVES - real) * 10_000n) / PUMP_INITIAL_REAL_TOKEN_RESERVES;
  return { progressPct: Number(progressBps) / 100, complete: false };
}

export function bondingCurvePda(mint: string): PublicKey | undefined {
  if (!looksLikeAddress(mint)) return undefined;
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('bonding-curve'), new PublicKey(mint).toBytes()],
    new PublicKey(PUMP_PROGRAM_ID),
  );
  return pda;
}

function readU64(data: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let index = 0; index < 8; index += 1) {
    value |= BigInt(data[offset + index] ?? 0) << BigInt(index * 8);
  }
  return value;
}
