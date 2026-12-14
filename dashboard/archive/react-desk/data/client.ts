import type { ControlAction, DeskSnapshot } from '../types';

/**
 * The dashboard talks to the desk through two routes:
 *
 *   GET  /api/desk     DeskSnapshot JSON
 *   POST /api/control  { "action": "pause" | "resume" | "kill" }
 *
 * In dev, Vite proxies `/api` to http://127.0.0.1:8787 (`npm run status` in the repo root).
 * That process only binds the loopback interface. It reads the journal and the paper book,
 * and pause/kill write the same runtime files the trading loop already watches.
 *
 * Live updates prefer GET /api/events (server-sent events). This poll is the fallback.
 * Open `/?sample=1` to stay on the built-in sample even when the API is up.
 * If the request fails, the page keeps the last real book and does not invent one.
 */
export async function fetchDesk(): Promise<DeskSnapshot> {
  const response = await fetch('/api/desk', { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`desk status ${response.status}`);
  return (await response.json()) as DeskSnapshot;
}

export async function downloadJournal(): Promise<void> {
  const response = await fetch('/api/journal', { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`journal export ${response.status}`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'journal.jsonl';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function postControl(action: ControlAction): Promise<DeskSnapshot> {
  const response = await fetch('/api/control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error(`desk control ${response.status}`);
  return (await response.json()) as DeskSnapshot;
}
