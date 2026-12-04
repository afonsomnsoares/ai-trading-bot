import type { AppConfig } from '../config.js';
import type { AnalystView, SecuritySnapshot, TokenCandidate } from '../types.js';
import { clamp, round } from '../util.js';

export interface HolderPoint {
  holderCount: number;
  at: number;
}

/**
 * Produces a score only. There is no approval field, and nothing in here can waive a filter kill.
 * Missing optional color (buyers, momentum) lowers the score. It does not invent a pass.
 */
export function analyze(
  candidate: TokenCandidate,
  snap: SecuritySnapshot,
  previous: HolderPoint | undefined,
  analyst: AppConfig['analyst'],
  watchlist: readonly string[],
  now: number,
  socialSignals: AppConfig['filters']['socialSignals'] = 'off',
): AnalystView {
  const momentumRaw =
    snap.priceChange5mPct === undefined ? 0 : clamp(snap.priceChange5mPct / analyst.targets.momentum5mPct, 0, 1);
  const buys = snap.buys5m;
  const sells = snap.sells5m;
  const ratioRaw =
    buys === undefined || sells === undefined || buys + sells <= 0 ? 0 : clamp(buys / (buys + sells), 0, 1);
  const buyersRaw =
    snap.uniqueBuyers5m === undefined ? 0 : clamp(snap.uniqueBuyers5m / analyst.targets.uniqueBuyers5m, 0, 1);

  let growthRaw = 0.4;
  let growthNote = 'no earlier holder sample; slight penalty';
  if (previous && snap.holderCount !== undefined && now - previous.at >= 60_000 && previous.holderCount > 0) {
    const growthPct = ((snap.holderCount - previous.holderCount) / previous.holderCount) * 100;
    growthRaw = clamp(growthPct / analyst.targets.holderGrowthPct, 0, 1);
    growthNote = `holder count ${previous.holderCount} -> ${snap.holderCount}`;
  }

  let smartRaw = 0.5;
  let smartNote = 'watchlist empty; treated as neutral, not as smart-money confirmation';
  if (watchlist.length > 0) {
    const hits = snap.smartMoneyHits ?? 0;
    smartRaw = clamp(hits, 0, 1);
    smartNote = snap.smartMoneyHits === undefined ? 'holder owners unknown' : `${hits} watchlist hit(s)`;
  }

  const factors: AnalystView['factors'] = [
    {
      name: 'momentum',
      raw: momentumRaw,
      weight: analyst.weights.momentum,
      note: snap.priceChange5mPct === undefined ? '5m change unknown' : `${snap.priceChange5mPct}%`,
    },
    {
      name: 'buySellRatio',
      raw: ratioRaw,
      weight: analyst.weights.buySellRatio,
      note: buys === undefined || sells === undefined ? 'txns unknown' : `${buys} buys / ${sells} sells`,
    },
    {
      name: 'uniqueBuyers',
      raw: buyersRaw,
      weight: analyst.weights.uniqueBuyers,
      note: snap.uniqueBuyers5m === undefined ? 'unknown' : `${snap.uniqueBuyers5m}`,
    },
    { name: 'holderGrowth', raw: growthRaw, weight: analyst.weights.holderGrowth, note: growthNote },
    { name: 'smartMoney', raw: smartRaw, weight: analyst.weights.smartMoney, note: smartNote },
  ];

  const weighted = factors.reduce((total, factor) => total + factor.raw * factor.weight, 0) * 100;
  const bundlePenalty = snap.bundlePct === undefined ? 0 : round(Math.min(6, snap.bundlePct / 10), 2);
  if (bundlePenalty > 0) {
    factors.push({
      name: 'bundleDrag',
      raw: bundlePenalty / 100,
      weight: 0,
      note: snap.bundleEvidence ?? `${snap.bundlePct}% concentration drag`,
    });
  }
  if (socialSignals === 'observe') {
    factors.push({
      name: 'social',
      raw: 0,
      weight: 0,
      note: snap.socialNote ? 'social link present; not scored' : 'no social signal; not a kill',
    });
  }
  const score = round(clamp(weighted - bundlePenalty, 0, 100), 2);

  return { agent: 'analyst', mint: candidate.mint, symbol: candidate.symbol, score, factors };
}
