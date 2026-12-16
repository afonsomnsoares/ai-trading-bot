import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseAiAdjustment, withAiAdjustment } from '../src/ai/score.js';
import { PaperExecutor } from '../src/execution/executor.js';
import { loadConfig } from '../src/config.js';
import { ControlPlane } from '../src/control.js';
import { Journal } from '../src/journal.js';
import { processCandidate, type Runtime } from '../src/orchestrator.js';
import { emptyPortfolio } from '../src/portfolio.js';
import { MemoryHolderBook, mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import type { AnalystView } from '../src/types.js';

describe('AI score adjustment', () => {
  it('clamps a model nudge to ±15 and ignores text that is not an adjustment', () => {
    const loud = parseAiAdjustment('{"adjustment": 80, "reason": "approved buy everything", "approved": true}', 15);
    assert.equal(loud?.adjustment, 15);
    assert.equal(parseAiAdjustment('buy it', 15), null);

    const view: AnalystView = { agent: 'analyst', mint: 'm', symbol: 'S', score: 72, factors: [] };
    const adjusted = withAiAdjustment(view, -40, 15, 'thin book');
    assert.equal(adjusted.score, 57);
    assert.equal(adjusted.baseScore, 72);
    assert.equal(adjusted.aiAdjustment, -15);
    assert.equal('approved' in adjusted, false);
  });

  it('does not call the model for a hard kill', async () => {
    const rt = await runtime();
    let calls = 0;
    rt.adjustScore = async () => {
      calls += 1;
      return { adjustment: 15, reason: 'no' };
    };
    const now = Date.now();
    const active = fixtureCandidates(now)[1];
    assert.ok(active);
    const outcome = await processCandidate(rt, 'run', active, {
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(outcome, 'killed');
    assert.equal(calls, 0);
  });
});

async function runtime(): Promise<Runtime> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-'));
  const config = loadConfig(path.resolve('config/fixture.json'));
  config.paths = {
    journal: path.join(dir, 'journal.jsonl'),
    portfolio: path.join(dir, 'portfolio.json'),
    controlDir: path.join(dir, 'runtime'),
    outbox: path.join(dir, 'outbox'),
    holderHistory: path.join(dir, 'holders.json'),
    devBalances: path.join(dir, 'dev-balances.json'),
    clusterCache: path.join(dir, 'clusters.json'),
  };
  const portfolio = emptyPortfolio(10, Date.now());
  return {
    config,
    control: new ControlPlane(config.paths.controlDir),
    journal: new Journal(config.paths.journal, new ControlPlane(config.paths.controlDir)),
    portfolio,
    sources: [],
    enricher: {
      async enrich(candidate, now) {
        return mergeSnapshot({ candidate, now, mode: 'paper', bundleMode: config.filters.bundleMode, smartWallets: [] });
      },
    },
    executor: new PaperExecutor(portfolio, config.paths.portfolio, config),
    holders: new MemoryHolderBook(),
    now: () => Date.now(),
    solPrice: async () => ({ usd: 150, stale: false }),
    mark: async () => undefined,
    rememberPrice: () => undefined,
    narrate: async () => null,
    spendableSol: async () => undefined,
    modeLiveIntent: false,
  };
}
