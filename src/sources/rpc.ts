import { Connection, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { asRecord, looksLikeAddress } from '../util.js';
import { transferTaxBpsFromMintJson } from './tokenTax.js';

const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');

export const BURN_ADDRESSES = new Set(['1nc1nerator11111111111111111111111111111111']);

export interface MintAccountFacts {
  mintAuthority: string | null | undefined;
  freezeAuthority: string | null | undefined;
  supplyRaw: string | undefined;
  decimals: number | undefined;
  /** Present only when the mint JSON has a Token-2022 transfer fee. Absent is unknown, not zero. */
  transferFeeBps?: number;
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
  const transferFeeBps = transferTaxBpsFromMintJson(data);
  const withFee = (facts: MintAccountFacts): MintAccountFacts =>
    transferFeeBps === undefined ? facts : { ...facts, transferFeeBps };
  if (!data || typeof data !== 'object') return withFee(empty);
  const parsed = (data as { parsed?: { type?: string; info?: Record<string, unknown> } }).parsed;
  if (!parsed || parsed.type !== 'mint' || !parsed.info) return withFee(empty);
  const info = parsed.info;
  return withFee({
    mintAuthority: info.mintAuthority === null || typeof info.mintAuthority === 'string' ? info.mintAuthority : undefined,
    freezeAuthority:
      info.freezeAuthority === null || typeof info.freezeAuthority === 'string' ? info.freezeAuthority : undefined,
    supplyRaw: typeof info.supply === 'string' ? info.supply : undefined,
    decimals: typeof info.decimals === 'number' ? info.decimals : undefined,
  });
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

/**
 * Raw token balance of `mint` held by `owner`.
 * A successful empty read is "0". A Token-2022 lookup that fails is unknown.
 */
export async function loadDevTokenBalance(connection: Connection, owner: string, mint: string): Promise<string | undefined> {
  if (!looksLikeAddress(owner) || !looksLikeAddress(mint)) return undefined;
  const ownerKey = new PublicKey(owner);
  const mintKey = new PublicKey(mint);
  const legacy = await connection.getParsedTokenAccountsByOwner(ownerKey, { mint: mintKey });
  let token2022: typeof legacy;
  try {
    token2022 = await connection.getParsedTokenAccountsByOwner(ownerKey, { programId: TOKEN_2022_PROGRAM_ID });
  } catch {
    return undefined;
  }
  const legacyRaw = sumTokenRows(legacy.value, mint, true);
  const extraRaw = sumTokenRows(token2022.value, mint, false);
  if (legacyRaw === undefined || extraRaw === undefined) return undefined;
  return (legacyRaw + extraRaw).toString();
}

function sumTokenRows(
  rows: readonly { account: { data: unknown } }[],
  mint: string,
  everyRowIsMint: boolean,
): bigint | undefined {
  let total = 0n;
  for (const row of rows) {
    const amount = accountAmount(row.account.data, mint);
    if (amount === 'bad') return undefined;
    if (amount === 'skip') {
      if (everyRowIsMint) return undefined;
      continue;
    }
    total += amount;
  }
  return total;
}

function accountAmount(data: unknown, mint: string): bigint | 'skip' | 'bad' {
  const info = asRecord(asRecord(asRecord(data)?.parsed)?.info);
  if (!info || info.mint !== mint) return 'skip';
  const amount = asRecord(info.tokenAmount)?.amount;
  if (typeof amount !== 'string' || !/^\d+$/.test(amount)) return 'bad';
  return BigInt(amount);
}

function ratioPct(part: bigint, whole: bigint): number {
  return Number((part * 10_000n) / whole) / 100;
}

export const PUMP_PROGRAM_ID = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_INITIAL_REAL_TOKEN_RESERVES = 793_100_000_000_000n;

export interface BondingCurveFacts {
  progressPct: number;
  complete: boolean;
  /** Present when the account includes the creator pubkey after the 49-byte prefix. */
  creator?: string;
}

/**
 * Decodes the original 49-byte prefix of a Pump.fun bonding-curve account.
 * Later fields are ignored. A short account is unknown, not complete.
 * `complete` is not LP burn proof.
 */
/** Creator pubkey stored immediately after the 49-byte curve prefix. Absent on older accounts. */
export function creatorFromCurve(data: Uint8Array | undefined): string | undefined {
  if (!data || data.length < 81) return undefined;
  const raw = data.subarray(49, 81);
  if (raw.every((byte) => byte === 0)) return undefined;
  const address = bs58.encode(raw);
  return looksLikeAddress(address) ? address : undefined;
}

export function parseBondingCurve(data: Uint8Array | undefined): BondingCurveFacts | undefined {
  if (!data || data.length < 49) return undefined;
  const creator = creatorFromCurve(data);
  const real = readU64(data, 24);
  const complete = data[48] === 1;
  const facts: BondingCurveFacts = complete
    ? { progressPct: 100, complete: true }
    : real >= PUMP_INITIAL_REAL_TOKEN_RESERVES
      ? { progressPct: 0, complete: false }
      : {
          progressPct:
            Number(((PUMP_INITIAL_REAL_TOKEN_RESERVES - real) * 10_000n) / PUMP_INITIAL_REAL_TOKEN_RESERVES) / 100,
          complete: false,
        };
  if (creator) facts.creator = creator;
  return facts;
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
