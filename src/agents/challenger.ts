import type { AnalystView, SecuritySnapshot } from '../types.js';
import { round } from '../util.js';

/**
 * The challenger can only cut a score or ask for a kill.
 * It has no approval field. A filter kill has already removed the mint before this runs.
 */
export interface Challenge {
  agent: 'challenger';
  mint: string;
  symbol: string;
  action: 'clear' | 'reduce' | 'kill';
  /** Never higher than the analyst score it was given. */
  score: number;
  analystScore: number;
  reasons: string[];
}

export function challenge(
  view: AnalystView,
  snap: SecuritySnapshot,
  limits: { minLiquidityUsd: number; maxTop10HolderPct: number },
): Challenge {
  const reasons: string[] = [];
  let score = view.score;
  const thin =
    snap.liquidityUsd !== undefined && snap.liquidityUsd < limits.minLiquidityUsd * 1.15;
  const concentrated =
    snap.top10HolderPct !== undefined && snap.top10HolderPct >= limits.maxTop10HolderPct - 5;
  const weak = snap.narrativeLabel === 'shill' || (snap.socialScore !== undefined && snap.socialScore < 25);
  if (thin && concentrated && weak) {
    reasons.push('thin liquidity, concentrated holders, and a weak narrative');
    return {
      agent: 'challenger',
      mint: view.mint,
      symbol: view.symbol,
      action: 'kill',
      score,
      analystScore: view.score,
      reasons,
    };
  }
  if (snap.clusterScore !== undefined && snap.clusterScore >= 55) {
    score = round(Math.max(0, score - 12), 2);
    reasons.push(`cluster score ${snap.clusterScore} cut the analyst by 12. Not an approval.`);
  } else if (weak && snap.narrativeLabel === 'shill') {
    score = round(Math.max(0, score - 15), 2);
    reasons.push('shill narrative cut the analyst by 15. Not an approval.');
  }
  if (score < view.score) {
    return {
      agent: 'challenger',
      mint: view.mint,
      symbol: view.symbol,
      action: 'reduce',
      score,
      analystScore: view.score,
      reasons,
    };
  }
  return {
    agent: 'challenger',
    mint: view.mint,
    symbol: view.symbol,
    action: 'clear',
    score: view.score,
    analystScore: view.score,
    reasons: ['no extra reason to cut the score'],
  };
}
