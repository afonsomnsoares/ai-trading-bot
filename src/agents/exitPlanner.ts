import type { AppConfig } from '../config.js';
import type { Position } from '../types.js';
import { round } from '../util.js';

/**
 * A proposal only. Risk still decides the exit, and this plan can only tighten.
 */
export interface ExitPlan {
  agent: 'exit-planner';
  mint: string;
  trailingStopPct: number;
  takeProfitSellPct: number | null;
  reason: string;
}

export function planExit(position: Position, price: number, config: AppConfig): ExitPlan | undefined {
  if (!(price > 0) || !(position.entryPriceUsd > 0)) return undefined;
  const gainPct = ((price - position.entryPriceUsd) / position.entryPriceUsd) * 100;
  let trail = position.trailingStopPct;
  let take: number | null = null;
  const reasons: string[] = [];
  if (gainPct >= 40) {
    const tighter = Math.min(trail, 8);
    if (tighter < trail) {
      trail = tighter;
      reasons.push(`price is up ${round(gainPct, 1)}%, so the trail tightens to ${tighter}%`);
    }
  }
  if (gainPct >= 30 && config.risk.takeProfitSteps.length === 0) {
    take = 25;
    reasons.push('up 30% with no take-profit ladder, so a 25% slice is proposed');
  }
  if (reasons.length === 0) return undefined;
  return {
    agent: 'exit-planner',
    mint: position.mint,
    trailingStopPct: trail,
    takeProfitSellPct: take,
    reason: reasons.join('. '),
  };
}
