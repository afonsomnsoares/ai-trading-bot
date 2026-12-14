import { sleep } from '../util.js';

export class RateLimitError extends Error {
  constructor(url: string) {
    super(`rate limited: ${url}`);
    this.name = 'RateLimitError';
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
  }
}

/**
 * One in-flight chain per host so parallel discovery cannot stampede a public API.
 */
export class HostLimiter {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly lastAt = new Map<string, number>();

  constructor(private readonly gapMs: number) {}

  async wait(url: string): Promise<void> {
    const host = new URL(url).host;
    const prev = this.tails.get(host) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(host, gate);
    await prev;
    try {
      const last = this.lastAt.get(host) ?? 0;
      const delay = this.gapMs - (Date.now() - last);
      if (delay > 0) await sleep(delay);
      this.lastAt.set(host, Date.now());
    } finally {
      release();
    }
  }
}

export interface JsonClient {
  getJson(url: string, headers?: Record<string, string>): Promise<unknown>;
  postJson(url: string, body: unknown): Promise<unknown>;
}

export interface HttpClientOptions {
  timeoutMs: number;
  limiter: HostLimiter;
  userAgent?: string;
}

export class HttpClient {
  constructor(private readonly options: HttpClientOptions) {}

  async getJson(url: string, headers?: Record<string, string>): Promise<unknown> {
    return this.request(url, { method: 'GET', headers });
  }

  async postJson(url: string, body: unknown): Promise<unknown> {
    return this.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  private async request(url: string, init: RequestInit): Promise<unknown> {
    await this.options.limiter.wait(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'user-agent': this.options.userAgent ?? 'ai-trading-bot/0.1 (paper)',
          ...init.headers,
        },
      });
      if (response.status === 429) throw new RateLimitError(url);
      if (!response.ok) throw new HttpError(response.status, url);
      return (await response.json()) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }
}
