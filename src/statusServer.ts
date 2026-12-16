import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { ControlPlane } from './control.js';
import { buildDeskSnapshot, buildReplaySnapshot, type DeskMode } from './deskView.js';
import { trackRecordCsv, trackRecordFromJournal } from './trackRecord.js';
import type { PortfolioState } from './types.js';

const port = Number(process.env.STATUS_PORT ?? 8787);
const configPath = path.resolve(process.argv[2] ?? 'config/paper.example.json');
const config = loadConfig(configPath);
const control = new ControlPlane(path.resolve(config.paths.controlDir));

const server = createServer((request, response) => {
  void handle(request, response).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'status failed';
    send(response, 500, { error: message });
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`desk status on http://127.0.0.1:${port}  config ${configPath}`);
});

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors());
    response.end();
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/desk') {
    send(response, 200, await snapshot());
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/journal') {
    const text = await readJournal(path.resolve(config.paths.journal), 8_000_000);
    response.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'content-disposition': 'attachment; filename="journal.jsonl"',
      'cache-control': 'no-store',
      ...cors(),
    });
    response.end(text);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/track-record') {
    const text = await readJournal(path.resolve(config.paths.journal), 8_000_000);
    const rows = trackRecordFromJournal(text);
    if (url.searchParams.get('format') === 'csv') {
      response.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="track-record.csv"',
        'cache-control': 'no-store',
        ...cors(),
      });
      response.end(trackRecordCsv(rows));
      return;
    }
    send(response, 200, { rows });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/replay') {
    const text = await readJournal(path.resolve(config.paths.journal), 8_000_000);
    const at = url.searchParams.get('at');
    if (!at) {
      const ticks = [...new Set(text.split('\n').map((line) => {
        try {
          return (JSON.parse(line) as { at?: string }).at;
        } catch {
          return undefined;
        }
      }).filter((value): value is string => Boolean(value)))].slice(-200);
      send(response, 200, { ticks });
      return;
    }
    send(response, 200, buildReplaySnapshot({
      mode: config.mode === 'live' ? 'live' : 'paper',
      journal: text,
      at,
      now: Date.now(),
      profile: config.filters.profile,
      onKill: config.risk.onKill,
    }));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/health') {
    const body = await snapshot();
    const failing = body.sourceHealth.filter((row) => !row.ok);
    send(response, 200, {
      ok: failing.length === 0 && body.control !== 'killed',
      mode: body.mode,
      control: body.control,
      equitySol: body.equitySol,
      openPositions: body.positions.length,
      pending: body.pending,
      sources: body.sourceHealth,
      killSummary: body.killSummary,
      updatedAt: body.updatedAt,
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/events') {
    await stream(request, response);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/api/control') {
    const action = await controlAction(request);
    if (action === 'pause') control.pause('dashboard');
    else if (action === 'resume') control.resume();
    else if (action === 'kill') control.kill('dashboard');
    else if (action === 'reset-kill') {
      control.resetKill();
      control.pause('dashboard');
    } else {
      send(response, 400, { error: 'action must be pause, resume, kill, or reset-kill' });
      return;
    }
    send(response, 200, await snapshot());
    return;
  }
  send(response, 404, { error: 'not found' });
}

async function stream(request: IncomingMessage, response: ServerResponse): Promise<void> {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    ...cors(),
  });
  let last = '';
  let closed = false;
  const push = async () => {
    if (closed) return;
    const body = JSON.stringify(await snapshot());
    if (body === last) return;
    last = body;
    response.write(`data: ${body}\n\n`);
  };
  try {
    await push();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'stream failed';
    if (!closed) response.write(`event: desk-error\ndata: ${JSON.stringify({ error: message })}\n\n`);
  }
  const timer = setInterval(() => {
    void push().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'stream failed';
      if (!closed) response.write(`event: desk-error\ndata: ${JSON.stringify({ error: message })}\n\n`);
    });
  }, 1000);
  request.on('close', () => {
    closed = true;
    clearInterval(timer);
  });
}

async function snapshot() {
  const [portfolio, journal] = await Promise.all([
    readPortfolio(path.resolve(config.paths.portfolio)),
    readJournal(path.resolve(config.paths.journal), 400_000),
  ]);
  const mode: DeskMode = config.mode === 'live' ? 'live' : 'paper';
  return buildDeskSnapshot({
    mode,
    control: control.isKilled() ? 'killed' : control.isPaused() ? 'paused' : 'running',
    portfolio,
    journal,
    now: Date.now(),
    profile: config.filters.profile,
    onKill: config.risk.onKill,
    sourceDegradedMs: config.alerts.sourceDegradedMs,
  });
}

async function controlAction(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2048) throw new Error('body too large');
    chunks.push(buffer);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { action?: unknown };
  return typeof parsed.action === 'string' ? parsed.action : undefined;
}

async function readPortfolio(file: string): Promise<PortfolioState | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as PortfolioState;
  } catch {
    return null;
  }
}

async function readJournal(file: string, maxBytes: number): Promise<string> {
  try {
    const text = await readFile(file, 'utf8');
    return text.length > maxBytes ? text.slice(-maxBytes) : text;
  } catch {
    return '';
  }
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors() });
  response.end(JSON.stringify(body));
}

function cors(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
}
