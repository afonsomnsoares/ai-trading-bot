import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { buildDeskSnapshot } from '../src/deskView.js';
import { emptyPortfolio } from '../src/portfolio.js';

describe('desk snapshot', () => {
  it('turns the journal into a feed, a round trip, and agent cards', () => {
    const now = Date.parse('2026-12-04T12:00:00.000Z');
    const book = emptyPortfolio(10, now);
    book.cashSol = 9.7;
    book.dayStartEquitySol = 10;
    book.positions.push({
      mint: 'Mint111111111111111111111111111111111111111',
      symbol: 'KEPT',
      decimals: 6,
      tokenRaw: '1',
      tokenUi: 1,
      entryPriceUsd: 0.004,
      entrySol: 0.25,
      openedAt: now,
      highWaterPriceUsd: 0.004,
      stopLossPct: 15,
      trailingStopPct: 12,
      priceMisses: 0,
    });
    const journal = [
      line('2026-12-03T11:00:00.000Z', 'execution', {
        mint: 'Sold111111111111111111111111111111111111111',
        symbol: 'HALO',
        status: 'filled',
        fill: { side: 'buy', sol: 0.22 },
      }),
      line('2026-12-04T11:00:00.000Z', 'scout', { count: 2, errors: [] }),
      line('2026-12-04T11:01:00.000Z', 'filter', {
        mint: 'Bad1111111111111111111111111111111111111111',
        symbol: 'MINTY',
        decision: 'kill',
        failures: [{ reason: 'mint authority still active' }],
      }),
      line('2026-12-04T11:02:00.000Z', 'execution', {
        mint: 'Mint111111111111111111111111111111111111111',
        symbol: 'KEPT',
        status: 'filled',
        fill: { side: 'buy', sol: 0.25 },
      }),
      line('2026-12-04T11:03:00.000Z', 'execution', {
        mint: 'Sold111111111111111111111111111111111111111',
        symbol: 'HALO',
        status: 'filled',
        fill: { side: 'sell', sol: 0.4 },
      }),
    ].join('\n');

    const snapshot = buildDeskSnapshot({ mode: 'paper', control: 'running', portfolio: book, journal, now });
    assert.equal(snapshot.events[0]?.kind, 'traded');
    assert.equal(snapshot.events[0]?.title, 'HALO');
    assert.equal(snapshot.events.at(-1)?.title, 'HALO');
    assert.equal(snapshot.positions[0]?.symbol, 'KEPT');
    assert.equal(snapshot.positions[0]?.pnlSol, null);
    assert.equal(snapshot.equityBasis, 'cost');
    assert.ok(Math.abs((snapshot.equitySol ?? 0) - 9.95) < 1e-9);
    assert.equal(snapshot.agents.find((agent) => agent.id === 'filter')?.lastAction, 'Killed MINTY');
    assert.equal(snapshot.metrics.tradesToday, 2);
    assert.equal(snapshot.closed.length, 1);
    assert.ok(Math.abs((snapshot.closed[0]?.pnlSol ?? 0) - 0.18) < 1e-9);
    assert.equal(snapshot.metrics.winRate, 100);
    assert.deepEqual(snapshot.equityHistory, []);
  });

  it('marks open pnl and equity when the book has a last price', () => {
    const now = Date.parse('2026-12-04T12:00:00.000Z');
    const book = emptyPortfolio(10, now);
    book.cashSol = 9.7;
    book.dayStartEquitySol = 10;
    book.lastSolPriceUsd = 150;
    book.positions.push({
      mint: 'Mint111111111111111111111111111111111111111',
      symbol: 'KEPT',
      decimals: 6,
      tokenRaw: '1000000',
      tokenUi: 1000,
      entryPriceUsd: 0.0375,
      entrySol: 0.25,
      openedAt: now,
      highWaterPriceUsd: 0.045,
      stopLossPct: 15,
      trailingStopPct: 12,
      priceMisses: 0,
      lastMarkPriceUsd: 0.045,
    });
    const journal = line('2026-12-04T11:59:00.000Z', 'equity', { equitySol: 10, basis: 'mark' });
    const snapshot = buildDeskSnapshot({ mode: 'paper', control: 'running', portfolio: book, journal, now });
    assert.equal(snapshot.equityBasis, 'mark');
    assert.ok(Math.abs((snapshot.equitySol ?? 0) - 10) < 1e-9);
    assert.ok(Math.abs((snapshot.positions[0]?.pnlSol ?? 0) - 0.05) < 1e-9);
    assert.ok(Math.abs((snapshot.positions[0]?.pnlPct ?? 0) - 20) < 1e-9);
    assert.equal(snapshot.equityHistory.length, 1);
    assert.equal(snapshot.equityHistory[0]?.equitySol, 10);
    assert.equal(snapshot.startingEquitySol, 10);
    assert.equal(snapshot.positions[0]?.openedAt, now);
    assert.equal(snapshot.positions[0]?.lastMarkPriceUsd, 0.045);
  });

  it('counts only the last 24 hours of kills and keeps source latency', () => {
    const now = Date.parse('2026-12-04T12:00:00.000Z');
    const journal = [
      line('2026-12-03T11:00:00.000Z', 'filter', { decision: 'kill', failures: [{ rule: 'old_rule' }] }),
      line('2026-12-04T11:00:00.000Z', 'filter', { decision: 'kill', failures: [{ rule: 'max_bundle_pct' }] }),
      line('2026-12-04T11:30:00.000Z', 'scout', {
        errors: [],
        timings: [{ source: 'pumpfun', ms: 42, ok: true }],
      }),
    ].join('\n');
    const snapshot = buildDeskSnapshot({ mode: 'paper', control: 'running', portfolio: emptyPortfolio(10, now), journal, now });
    assert.deepEqual(snapshot.killSummary, [{ rule: 'max_bundle_pct', count: 1 }]);
    assert.equal(snapshot.sourceHealth.find((row) => row.source === 'pumpfun')?.latencyMs, 42);
    assert.equal(snapshot.startingEquitySol, 10);
  });

  it('the paper desk page renders the live fields', async () => {
    const html = await readFile(new URL('../dashboard/index.html', import.meta.url), 'utf8');
    assert.match(html, /startingEquitySol/);
    assert.match(html, /lastMarkPriceUsd/);
    assert.match(html, /openedAt/);
    assert.match(html, /Kills in the last 24h/);
    assert.match(html, /Kill is active/);
    assert.match(html, /A position with no price stays open/);
  });
});

function line(at: string, type: string, payload: unknown): string {
  return JSON.stringify({ at, runId: 'test', type, payload });
}
