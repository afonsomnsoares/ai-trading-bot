export function sol(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '--';
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function signedSol(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '--';
  const body = sol(Math.abs(value), digits);
  if (value > 0) return `+${body}`;
  if (value < 0) return `-${body}`;
  return body;
}

/** Display faces stay on Latin fonts. Other scripts fall back to the UI face so glyphs are not clipped. */
export function face(value: string, displayClass: string): string {
  if (/[^\u0000-\u024F]/.test(value)) return 'font-sans text-lg font-semibold leading-snug';
  return displayClass;
}

export function percent(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return '--';
  return `${value.toFixed(digits)}%`;
}

export function price(value: number): string {
  if (!Number.isFinite(value)) return '--';
  if (value >= 1) return value.toFixed(2);
  if (value >= 0.01) return value.toFixed(4);
  return value.toFixed(6);
}

export function timeAgo(iso: string | null, now: number): string {
  if (!iso) return 'never';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'never';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function tone(value: number | null): 'good' | 'bad' | 'muted' {
  if (value === null || value === 0) return 'muted';
  return value > 0 ? 'good' : 'bad';
}
