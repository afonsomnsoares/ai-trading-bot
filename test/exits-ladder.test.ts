import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analyze } from '../src/agents/analyst.js';
import { decideEntry, decideExits } from '../src/agents/risk.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { emptyPortfolio, partialSellRaw } from '../src/portfolio.js';
import { mergeSnapshot } from '../src/sources/enrich.js';
import { fixtureCandidates } from '../src/sources/fixture.js';
import type { PortfolioState, Position, RiskDecision } from '../src/types.js';

const base = loadConfig(path.resolve('config/fixture.json'));
const NOW = 1_700_000_000_000;
const SOL = 100;
const MINT = 'LadderMint1111111111111111111111111111111';
const STEPS = [
  { gainPct: 50, sellPct: 25 },
  { gainPct: 100, sellPct: 25 },
];

function configWith(risk: Partial<AppConfig['risk']>): AppConfig {
  return { ...base, risk: { ...base.risk, ...risk } };
}

function held(overrides: Partial<Position> = {}): Position {
  return {
    mint: MINT,
    symbol: 'MEME',
    decimals: 6,
    tokenRaw: '1000000',
    tokenUi: 1,
    entryPriceUsd: 1,
    entrySol: 0.01,
    openedAt: NOW,
    highWaterPriceUsd: 1,
    stopLossPct: 15,
    trailingStopPct: 12,
    priceMisses: 0,
    entryTokenRaw: '1000000',
    ...overrides,
  };
}

function book(pos: Position, patch?: (portfolio: PortfolioState) => void): PortfolioState {
  const portfolio = emptyPortfolio(10, NOW);
  portfolio.positions.push(pos);
  patch?.(portfolio);
  return portfolio;
}

function sellAt(
  pos: Position,
  price: number,
  risk: Partial<AppConfig['risk']> = {},
  devBalances?: ReadonlyMap<string, string>,
  portfolio: PortfolioState = book(pos),
): RiskDecision[] {
  return decideExits({
    portfolio,
    marks: new Map([[pos.mint, price]]),
    solPriceUsd: SOL,
    config: configWith(risk),
    now: NOW,
    ...(devBalances ? { devBalances } : {}),
  });
}

function onlySell(decisions: RiskDecision[]) {
  assert.equal(decisions.length, 1);
  const decision = decisions[0];
  assert.ok(decision?.approved);
  if (!decision?.approved) throw new Error('exit was not approved');
  return decision;
}

describe('exit ladder', () => {
  it('sells the whole position on a 20% drop when the ladder is empty', () => {
    const pos = held({
      openedAt: NOW - 60_000,
      devWallet: 'DevWallet1111111111111111111111111111111',
      devBalanceRaw: '1000000',
    });
    const decision = onlySell(
      sellAt(
        pos,
        0.8,
        { takeProfitSteps: [], maxHoldSec: 1, devSellDropPct: 50 },
        new Map([[pos.mint, '1']]),
      ),
    );
    assert.equal(decision.order.exitKind, 'stop');
    assert.equal(decision.order.side, 'sell');
    assert.equal(decision.order.tokenRaw, pos.tokenRaw);
    assert.equal(decision.order.sizeSol, 0.008);
    assert.equal(partialSellRaw(decision.order.tokenRaw, pos.tokenRaw), undefined);
    assert.match(decision.reasons[0] ?? '', /stop:/);
  });

  it('emits one 25% take-profit at +60% and leaves the rest', () => {
    const pos = held({
      highWaterPriceUsd: 1.6,
      openedAt: NOW - 60_000,
      devBalanceRaw: '1000000',
    });
    const decision = onlySell(
      sellAt(
        pos,
        1.6,
        { takeProfitSteps: STEPS, maxHoldSec: 30, devSellDropPct: 50 },
        new Map([[pos.mint, '1']]),
      ),
    );
    assert.equal(decision.order.exitKind, 'take-profit');
    assert.equal(decision.order.tokenRaw, '250000');
    assert.ok(BigInt(decision.order.tokenRaw) < BigInt(pos.tokenRaw));
    assert.equal(partialSellRaw(decision.order.tokenRaw, pos.tokenRaw), '250000');
    assert.equal(decision.order.sizeSol, 0.004);
    assert.match(decision.reasons[0] ?? '', /take-profit:/);
  });

  it('does not repeat a filled step and sells the next slice from the original size', () => {
    const pos = held({ tokenRaw: '750000', tokenUi: 0.75, highWaterPriceUsd: 1.6 });
    assert.equal(sellAt(pos, 1.6, { takeProfitSteps: STEPS, maxHoldSec: 0, devSellDropPct: 0 }).length, 0);

    const next = held({ tokenRaw: '750000', tokenUi: 0.75, highWaterPriceUsd: 2 });
    const decision = onlySell(sellAt(next, 2, { takeProfitSteps: STEPS, maxHoldSec: 0, devSellDropPct: 0 }));
    assert.equal(decision.order.exitKind, 'take-profit');
    assert.equal(decision.order.tokenRaw, '250000');
    assert.ok(BigInt(decision.order.tokenRaw) < BigInt(next.tokenRaw));
    assert.equal(decision.order.sizeSol, 0.005);
  });

  it('trail giveback sells the whole position before a take-profit step', () => {
    const pos = held({ highWaterPriceUsd: 2 });
    const decision = onlySell(sellAt(pos, 1.5, { takeProfitSteps: STEPS, maxHoldSec: 0, devSellDropPct: 0 }));
    assert.equal(decision.order.exitKind, 'trail');
    assert.equal(decision.order.tokenRaw, pos.tokenRaw);
    assert.match(decision.reasons[0] ?? '', /trail:/);
  });

  it('fires a full timer sell and stays quiet when the timer is off', () => {
    const pos = held({ openedAt: NOW - 10_000 });
    const fired = onlySell(sellAt(pos, 1, { takeProfitSteps: [], maxHoldSec: 5, devSellDropPct: 0 }));
    assert.equal(fired.order.exitKind, 'timer');
    assert.equal(fired.order.tokenRaw, pos.tokenRaw);
    assert.equal(fired.order.sizeSol, 0.01);
    assert.equal(partialSellRaw(fired.order.tokenRaw, pos.tokenRaw), undefined);

    assert.equal(sellAt(pos, 1, { takeProfitSteps: [], maxHoldSec: 0, devSellDropPct: 0 }).length, 0);
    assert.equal(sellAt(held(), 1, { takeProfitSteps: [], maxHoldSec: 5, devSellDropPct: 0 }).length, 0);
  });

  it('sells when the dev balance drops and ignores a missing or zero reading', () => {
    const pos = held({ devWallet: 'DevWallet1111111111111111111111111111111', devBalanceRaw: '1000000' });
    const risk = { takeProfitSteps: [] as AppConfig['risk']['takeProfitSteps'], maxHoldSec: 0, devSellDropPct: 30 };
    const fired = onlySell(sellAt(pos, 1, risk, new Map([[pos.mint, '700000']])));
    assert.equal(fired.order.exitKind, 'dev-sell');
    assert.equal(fired.order.tokenRaw, pos.tokenRaw);
    assert.equal(fired.order.sizeSol, 0.01);

    assert.equal(sellAt(pos, 1, risk, new Map([[pos.mint, '700001']])).length, 0);
    assert.equal(sellAt(pos, 1, risk, new Map([[pos.mint, 'nope']])).length, 0);
    assert.equal(sellAt(pos, 1, risk, new Map([['other-mint', '1']])).length, 0);
    assert.equal(sellAt(held({ devBalanceRaw: '0' }), 1, risk, new Map([[MINT, '0']])).length, 0);

    const quiet = decideExits({
      portfolio: book(pos),
      marks: new Map([[pos.mint, 1]]),
      solPriceUsd: SOL,
      config: configWith(risk),
      now: NOW,
    });
    assert.equal(quiet.length, 0);
  });

  it('still approves the exit when the book is past the daily loss limit', () => {
    const pos = held();
    const portfolio = book(pos, (state) => {
      state.cashSol = 9.4;
      state.dayStartEquitySol = 10;
      state.realizedPnlSol = -0.6;
    });
    const decision = onlySell(
      sellAt(pos, 0.8, { takeProfitSteps: [], maxHoldSec: 0, devSellDropPct: 0 }, undefined, portfolio),
    );
    assert.equal(decision.order.exitKind, 'stop');
    assert.equal(decision.order.side, 'sell');
    assert.equal(decision.order.tokenRaw, pos.tokenRaw);
  });

  it('does not sell a mint that is still waiting for confirmation', () => {
    const pos = held();
    const portfolio = book(pos, (state) => {
      state.pendingConfirmations.push({
        decisionId: 'pending-sell',
        signature: 'sig',
        mint: pos.mint,
        symbol: pos.symbol,
        side: 'sell',
        submittedAt: NOW,
        sizeSol: 0.008,
        decimals: pos.decimals,
        tokenRaw: pos.tokenRaw,
        outAmount: '1',
        referencePriceUsd: 0.8,
        stopLossPct: pos.stopLossPct,
        trailingStopPct: pos.trailingStopPct,
        score: null,
      });
    });
    assert.equal(sellAt(pos, 0.8, { takeProfitSteps: [], maxHoldSec: 0, devSellDropPct: 0 }, undefined, portfolio).length, 0);
  });

  it('copies the dev balance onto a buy and does not size from it', () => {
    const clean = fixtureCandidates(NOW)[0];
    assert.ok(clean);
    const snap = mergeSnapshot({
      candidate: clean,
      now: NOW,
      mode: 'paper',
      bundleMode: base.filters.bundleMode,
      smartWallets: [],
    });
    const view = analyze(clean, snap, undefined, base.analyst, [], NOW);
    snap.devWallet = 'DevWallet1111111111111111111111111111111';
    snap.devBalanceRaw = '100000000000000';
    const decision = decideEntry({
      view,
      snap,
      portfolio: emptyPortfolio(10, NOW),
      equitySol: 10,
      solPriceUsd: 150,
      spendableSol: undefined,
      config: base,
      now: NOW,
      entriesBlocked: false,
      blockReason: undefined,
    });
    assert.equal(decision.approved, true);
    if (decision.approved) {
      assert.equal(decision.order.sizeSol, 0.25);
      assert.equal(decision.order.devWallet, snap.devWallet);
      assert.equal(decision.order.devBalanceRaw, snap.devBalanceRaw);
    }
  });
});
