import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ControlPlane } from './control.js';
import { redact } from './util.js';

export interface JournalEvent {
  at: string;
  runId: string;
  type: string;
  payload: unknown;
}

/**
 * A trade that is not written down is not allowed to proceed.
 * If the append fails, the control plane is killed and the error is rethrown
 * before the executor is invoked for new decisions.
 */
export class Journal {
  constructor(
    private readonly file: string,
    private readonly control: ControlPlane,
  ) {}

  async write(event: JournalEvent): Promise<void> {
    const line = JSON.stringify({ ...event, payload: redact(event.payload) });
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      await appendFile(this.file, `${line}\n`, 'utf8');
    } catch (error) {
      this.control.kill('journal write failed');
      throw error;
    }
  }
}

export interface LiveIntent {
  decisionId: string;
  mint: string;
  side: string;
}

/**
 * Live mode refuses to start when an intent has no matching result.
 * That means a process died after deciding to send, or after sending, and a human
 * should reconcile the wallet before the bot trades again.
 */
export async function findDanglingLiveIntents(file: string): Promise<LiveIntent[]> {
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  const tail = text.length > 500_000 ? text.slice(-500_000) : text;
  const intents = new Map<string, LiveIntent>();
  const done = new Set<string>();
  for (const line of tail.split('\n')) {
    if (!line.trim()) continue;
    let parsed: JournalEvent;
    try {
      parsed = JSON.parse(line) as JournalEvent;
    } catch {
      continue;
    }
    const payload = parsed.payload as { decisionId?: string; mint?: string; side?: string } | null;
    const decisionId = payload?.decisionId;
    if (!decisionId) continue;
    if (parsed.type === 'live-intent') {
      intents.set(decisionId, {
        decisionId,
        mint: payload?.mint ?? '',
        side: payload?.side ?? '',
      });
    }
    if (parsed.type === 'execution') done.add(decisionId);
  }
  return [...intents.values()].filter((intent) => !done.has(intent.decisionId));
}
