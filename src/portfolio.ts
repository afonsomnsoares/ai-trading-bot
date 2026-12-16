import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { PaperFill, PortfolioState, Position } from './types.js';
import { round, uiFromRaw, utcDay } from './util.js';

export function emptyPortfolio(startingEquitySol: number, now: number): PortfolioState {
  return {
    cashSol: round(startingEquitySol, 9),
    realizedPnlSol: 0,
    dayKey: utcDay(now),
    dayStartEquitySol: round(startingEquitySol, 9),
    positions: [],
    usedDecisionIds: [],
    pendingMints: [],
    pendingConfirmations: [],
  };
}

/**
 * A corrupt book must not be replaced with a fresh bankroll.
 * Deleting it is a manual action.
 */
export async function loadPortfolio(file: string, config: AppConfig, now: number): Promise<PortfolioState> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return emptyPortfolio(config.risk.startingEquitySol, now);
    throw new Error(`Could not read portfolio ${file}`);
  }
  let parsed: PortfolioState;
  try {
    parsed = JSON.parse(text) as PortfolioState;
  } catch {
    throw new Error(`Portfolio ${file} is corrupt. Refusing to reset it automatically.`);
  }
  if (!Array.isArray(parsed.positions) || typeof parsed.cashSol !== 'number') {
    throw new Error(`Portfolio ${file} is missing required fields. Refusing to reset it automatically.`);
  }
  parsed.usedDecisionIds ??= [];
  parsed.pendingMints ??= [];
  parsed.pendingConfirmations ??= [];
  return parsed;
}

export async function savePortfolio(file: string, state: PortfolioState): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2));
  await rename(tmp, file);
}

export function markEquitySol(
  state: PortfolioState,
  marksUsd: ReadonlyMap<string, number>,
  solPriceUsd: number,
): number | undefined {
  if (!(solPriceUsd > 0)) return undefined;
  let positionSol = 0;
  for (const position of state.positions) {
    const mark = marksUsd.get(position.mint);
    if (mark === undefined || !(mark > 0)) return undefined;
    positionSol += (position.tokenUi * mark) / solPriceUsd;
  }
  return state.cashSol + positionSol;
}

export function rollDay(state: PortfolioState, equitySol: number, now: number): void {
  const day = utcDay(now);
  if (state.dayKey === day) return;
  state.dayKey = day;
  state.dayStartEquitySol = round(equitySol, 9);
  state.liveEntriesToday = 0;
}

export function dailyPnlSol(state: PortfolioState, equitySol: number): number {
  return equitySol - state.dayStartEquitySol;
}

export function findPosition(state: PortfolioState, mint: string): Position | undefined {
  return state.positions.find((position) => position.mint === mint);
}

/** A sell raw strictly below the held raw is a slice. Everything else closes the position. */
export function partialSellRaw(orderRaw: string | null | undefined, heldRaw: string | undefined): string | undefined {
  if (!orderRaw || !heldRaw) return undefined;
  try {
    const sold = BigInt(orderRaw);
    const held = BigInt(heldRaw);
    if (sold > 0n && sold < held) return orderRaw;
  } catch {
    return undefined;
  }
  return undefined;
}

export function applyBuy(state: PortfolioState, position: Position, solSpent: number, decisionId: string): void {
  state.cashSol = round(state.cashSol - solSpent, 9);
  state.positions.push(position);
  remember(state, decisionId);
}

/**
 * `soldRaw` below the held amount is a partial sell. The cost basis shrinks in proportion.
 * Absent, zero, or a raw amount at least the held size closes the position.
 */
export function applySell(
  state: PortfolioState,
  mint: string,
  fill: PaperFill,
  decisionId: string,
  soldRaw?: string,
): number {
  const index = state.positions.findIndex((position) => position.mint === mint);
  const existing = index >= 0 ? state.positions[index] : undefined;
  if (!existing) throw new Error(`no position to sell for ${mint}`);
  const heldRaw = BigInt(existing.tokenRaw);
  const sold = soldRaw === undefined ? heldRaw : BigInt(soldRaw);
  const partial = sold > 0n && sold < heldRaw;
  if (!partial) {
    const pnl = round(fill.sol - existing.entrySol, 9);
    state.cashSol = round(state.cashSol + fill.sol, 9);
    state.realizedPnlSol = round(state.realizedPnlSol + pnl, 9);
    state.positions.splice(index, 1);
    remember(state, decisionId);
    return pnl;
  }
  if (!existing.entryTokenRaw) existing.entryTokenRaw = heldRaw.toString();
  const cost = round(existing.entrySol * (Number(sold) / Number(heldRaw)), 9);
  const pnl = round(fill.sol - cost, 9);
  existing.tokenRaw = (heldRaw - sold).toString();
  existing.tokenUi = uiFromRaw(existing.tokenRaw, existing.decimals);
  existing.entrySol = round(Math.max(0, existing.entrySol - cost), 9);
  state.cashSol = round(state.cashSol + fill.sol, 9);
  state.realizedPnlSol = round(state.realizedPnlSol + pnl, 9);
  remember(state, decisionId);
  return pnl;
}

export function tokenUiOf(position: Position): number {
  return uiFromRaw(position.tokenRaw, position.decimals);
}

export function markDecisionUsed(state: PortfolioState, decisionId: string): void {
  remember(state, decisionId);
}

export function markPending(state: PortfolioState, mint: string): void {
  if (!state.pendingMints.includes(mint)) state.pendingMints.push(mint);
}

export function clearPending(state: PortfolioState, mint: string): boolean {
  const before = state.pendingMints.length;
  state.pendingMints = state.pendingMints.filter((item) => item !== mint);
  return state.pendingMints.length !== before;
}

function remember(state: PortfolioState, decisionId: string): void {
  state.usedDecisionIds.push(decisionId);
  if (state.usedDecisionIds.length > 500) {
    state.usedDecisionIds.splice(0, state.usedDecisionIds.length - 500);
  }
}
