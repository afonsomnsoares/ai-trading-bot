import type { TokenCandidate } from '../types.js';
import { asRecord, looksLikeAddress, str } from '../util.js';

export const PUMP_STREAM_URL = 'wss://pumpportal.fun/api/data';

export interface MintSocket {
  send(data: string): void;
  close(): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  addEventListener(type: 'error', listener: () => void): void;
}

/**
 * A PumpPortal `create` event. The trader on that event is the dev wallet.
 * Anything that is not a create is ignored. This does not approve a buy.
 */
export function parsePumpPortalEvent(raw: unknown, now: number): TokenCandidate | undefined {
  const text = typeof raw === 'string' ? raw : undefined;
  let body: unknown = raw;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }
  const event = asRecord(body);
  if (!event || event.txType !== 'create') return undefined;
  const mint = str(event.mint);
  if (!looksLikeAddress(mint)) return undefined;
  const dev = str(event.traderPublicKey) ?? str(event.creator);
  return {
    mint,
    symbol: str(event.symbol) ?? 'UNKNOWN',
    name: str(event.name) ?? 'Unknown',
    source: 'pumpstream',
    createdAtMs: now,
    bondingComplete: false,
    devWallet: looksLikeAddress(dev) ? dev : undefined,
    socialNote: str(event.twitter),
  };
}

/**
 * Buffers new Pump.fun mints from the websocket and wakes the loop when one arrives.
 * A closed socket is reported on the next discover, then the source tries to open again.
 */
export class PumpStreamSource {
  id = 'pumpstream' as const;

  private readonly buffer: TokenCandidate[] = [];
  private readonly listeners = new Set<() => void>();
  private socket: MintSocket | undefined;
  private opened = false;
  private stopped = false;
  private failed: string | undefined;

  constructor(
    private readonly url: string,
    private readonly now: () => number,
    private readonly open: (url: string) => MintSocket = defaultSocket,
  ) {}

  start(): void {
    if (this.stopped || this.socket) return;
    let socket: MintSocket;
    try {
      socket = this.open(this.url);
    } catch (error) {
      this.failed = error instanceof Error ? error.message : 'pump stream failed to open';
      return;
    }
    this.socket = socket;
    socket.addEventListener('open', () => {
      this.opened = true;
      this.failed = undefined;
      socket.send(JSON.stringify({ method: 'subscribeNewToken' }));
    });
    socket.addEventListener('message', (event) => {
      const candidate = parsePumpPortalEvent(event.data, this.now());
      if (!candidate) return;
      this.buffer.push(candidate);
      if (this.buffer.length > 50) this.buffer.shift();
      for (const listener of this.listeners) listener();
    });
    socket.addEventListener('close', () => {
      this.socket = undefined;
      this.opened = false;
      if (!this.stopped) this.failed = 'pump stream closed';
    });
    socket.addEventListener('error', () => {
      if (!this.opened) this.failed = 'pump stream failed to open';
    });
  }

  stop(): void {
    this.stopped = true;
    this.socket?.close();
    this.socket = undefined;
  }

  pending(): number {
    return this.buffer.length;
  }

  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async discover(limit: number): Promise<TokenCandidate[]> {
    if (!this.socket && !this.stopped) this.start();
    if (this.failed && this.buffer.length === 0) {
      const message = this.failed;
      this.failed = undefined;
      throw new Error(message);
    }
    return this.buffer.splice(0, limit);
  }
}

function defaultSocket(url: string): MintSocket {
  return new WebSocket(url);
}
