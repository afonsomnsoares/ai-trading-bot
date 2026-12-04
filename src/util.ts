export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isPosNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

export function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Base58-looking Solana address. Filter still fail-closes if RPC cannot load the mint. */
export function looksLikeAddress(value: string | undefined): value is string {
  return typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
}

export function rawFromUi(ui: number, decimals: number): string {
  const factor = 10 ** decimals;
  if (!Number.isFinite(ui) || ui < 0) return '0';
  return BigInt(Math.round(ui * factor)).toString();
}

export function uiFromRaw(raw: string, decimals: number): number {
  const value = BigInt(raw);
  const factor = 10 ** decimals;
  const whole = value / BigInt(factor);
  const frac = value % BigInt(factor);
  return Number(whole) + Number(frac) / factor;
}

const SENSITIVE_KEY = /secret|private|api[_-]?key|authorization|passwd|password/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  const record = asRecord(value);
  if (!record) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(record)) {
    out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redact(inner);
  }
  return out;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'unknown error';
}
