import { asRecord, num, round } from '../util.js';

/**
 * Token-2022 transfer fee in basis points.
 * Reads `transferFeeBasisPoints`, preferring `transferFeeConfig.newerTransferFee` over the older fee.
 * A missing field is unknown, not zero. An explicit 0 stays 0.
 */
export function transferTaxBpsFromMintJson(account: unknown): number | undefined {
  return findTransferFeeBps(account, new Set<object>());
}

/** Basis points to a percent. Undefined stays undefined, including when the fee field was absent. */
export function transferTaxPct(bps: number | undefined): number | undefined {
  if (bps === undefined) return undefined;
  return round(bps / 100, 2);
}

function findTransferFeeBps(node: unknown, seen: Set<object>): number | undefined {
  if (node === null || typeof node !== 'object' || node instanceof Uint8Array) return undefined;
  if (seen.has(node)) return undefined;
  seen.add(node);

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findTransferFeeBps(item, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  const record = node as Record<string, unknown>;
  if (record.extension === 'transferFeeConfig') {
    const fromState = newerTransferFeeBps(asRecord(record.state));
    if (fromState !== undefined) return fromState;
  }

  const config = asRecord(record.transferFeeConfig);
  const fromConfig = newerTransferFeeBps(config);
  if (fromConfig !== undefined) return fromConfig;
  const fromConfigState = newerTransferFeeBps(asRecord(config?.state));
  if (fromConfigState !== undefined) return fromConfigState;

  const fromNewer = newerTransferFeeBps(record);
  if (fromNewer !== undefined) return fromNewer;

  if ('transferFeeBasisPoints' in record && !('newerTransferFee' in record) && !('olderTransferFee' in record)) {
    const direct = readBps(record.transferFeeBasisPoints);
    if (direct !== undefined) return direct;
  }

  for (const [key, value] of Object.entries(record)) {
    if (key === 'olderTransferFee' && 'newerTransferFee' in record) continue;
    const found = findTransferFeeBps(value, seen);
    if (found !== undefined) return found;
  }
  return undefined;
}

function newerTransferFeeBps(record: Record<string, unknown> | undefined): number | undefined {
  if (!record) return undefined;
  const newer = asRecord(record.newerTransferFee);
  if (!newer || !('transferFeeBasisPoints' in newer)) return undefined;
  return readBps(newer.transferFeeBasisPoints);
}

function readBps(value: unknown): number | undefined {
  const parsed = num(value);
  if (parsed === undefined || parsed < 0) return undefined;
  return parsed;
}
