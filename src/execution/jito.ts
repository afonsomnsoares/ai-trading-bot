import { asRecord } from '../util.js';

/**
 * Mainnet tip accounts published by Jito `getTipAccounts`.
 * These are public addresses, not secrets.
 */
export const jitoTipAccounts = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
] as const;

/** Index into {@link jitoTipAccounts}. Non-finite seeds use the first account. */
export function tipAccount(seed: number): string {
  const count = jitoTipAccounts.length;
  const truncated = Math.trunc(seed);
  const index = Number.isFinite(truncated) ? ((truncated % count) + count) % count : 0;
  return jitoTipAccounts[index] ?? jitoTipAccounts[0];
}

/** Live session-key sends use this. Paper mode never reaches it. */
export function chooseSubmit(submitVia: string | undefined): 'jito' | 'rpc' {
  return submitVia === 'jito' ? 'jito' : 'rpc';
}

/**
 * One JSON-RPC `sendBundle` call. A timeout or a rejection is not retried.
 * Errors never include the signed transactions or the endpoint.
 */
export async function sendJitoBundle(
  http: { postJson(url: string, body: unknown): Promise<unknown> },
  url: string,
  signedTransactionsBase58: readonly string[],
): Promise<string> {
  let response: unknown;
  try {
    response = await http.postJson(url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'sendBundle',
      params: [signedTransactionsBase58],
    });
  } catch {
    throw new Error('Jito sendBundle failed');
  }
  const record = asRecord(response);
  if (record?.error != null) throw new Error('Jito sendBundle was rejected');
  const result = record?.result;
  if (typeof result !== 'string' || result.length === 0) {
    throw new Error('Jito sendBundle did not return a bundle id');
  }
  return result;
}
