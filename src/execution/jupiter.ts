import { Keypair, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import type { JsonClient } from '../net/http.js';
import { WSOL_MINT } from '../types.js';
import { asRecord, str } from '../util.js';

export function keypairFromSecret(secret: string): Keypair {
  const trimmed = secret.trim();
  if (!trimmed) throw new Error('signer secret is empty');
  try {
    const bytes = trimmed.startsWith('[')
      ? Uint8Array.from(JSON.parse(trimmed) as number[])
      : bs58.decode(trimmed);
    return Keypair.fromSecretKey(bytes);
  } catch {
    throw new Error('signer secret could not be decoded');
  }
}

export async function jupiterQuote(
  http: JsonClient,
  baseUrl: string,
  input: { inputMint: string; outputMint: string; amountRaw: string; slippageBps: number },
): Promise<unknown> {
  const url = new URL(`${baseUrl.replace(/\/$/, '')}/quote`);
  url.searchParams.set('inputMint', input.inputMint);
  url.searchParams.set('outputMint', input.outputMint);
  url.searchParams.set('amount', input.amountRaw);
  url.searchParams.set('slippageBps', String(input.slippageBps));
  return http.getJson(url.toString());
}

export async function jupiterSwapTransaction(
  http: JsonClient,
  baseUrl: string,
  quote: unknown,
  userPublicKey: string,
  fee?: { level: 'medium' | 'high' | 'veryHigh'; maxLamports: number },
): Promise<string | undefined> {
  const body = await http.postJson(`${baseUrl.replace(/\/$/, '')}/swap`, {
    quoteResponse: quote,
    userPublicKey,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    ...(fee && fee.maxLamports > 0
      ? {
          prioritizationFeeLamports: {
            priorityLevelWithMaxLamports: { priorityLevel: fee.level, maxLamports: fee.maxLamports },
          },
        }
      : {}),
  });
  return str(asRecord(body)?.swapTransaction);
}

export function buyAmountRaw(sizeSol: number): string {
  return BigInt(Math.round(sizeSol * 1_000_000_000)).toString();
}

export function quoteMints(side: 'buy' | 'sell', mint: string): { inputMint: string; outputMint: string } {
  return side === 'buy' ? { inputMint: WSOL_MINT, outputMint: mint } : { inputMint: mint, outputMint: WSOL_MINT };
}

export function deserializeSwap(base64Tx: string): VersionedTransaction {
  return VersionedTransaction.deserialize(Buffer.from(base64Tx, 'base64'));
}
