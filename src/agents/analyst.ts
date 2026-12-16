import type { AppConfig } from '../config.js';
import { socialScoreFromNote } from '../sources/social.js';
import type { AnalystView, SecuritySnapshot, TokenCandidate } from '../types.js';
import { clamp, isFiniteNumber, round } from '../util.js';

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
  socialWeight = 0,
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
  const contextNudge = contextFactors(snap, factors);
  const quantitative = clamp(weighted - bundlePenalty + contextNudge, 0, 100);
  let score = quantitative;
  const socialScore =
    isFiniteNumber(snap.socialScore) && snap.socialScore >= 0 && snap.socialScore <= 100
      ? snap.socialScore
      : socialScoreFromNote(snap.socialNote);
  if (socialSignals === 'observe') {
    factors.push({
      name: 'social',
      raw: 0,
      weight: 0,
      note: snap.socialNote ? 'social link present; not scored' : 'no social signal; not a kill',
    });
  } else if (socialSignals === 'score' && socialScore !== undefined && socialWeight > 0) {
    // Configurable blend. Still cannot kill, approve, or waive a filter.
    const blended = quantitative * (1 - socialWeight) + socialScore * socialWeight;
    const delta = clamp(blended - quantitative, -socialWeight * 100, socialWeight * 100);
    score = clamp(quantitative + delta, 0, 100);
    const signed = `${delta >= 0 ? '+' : ''}${round(delta, 2)}`;
    factors.push({
      name: 'social',
      raw: 0,
      weight: socialWeight,
      note: `blended ${signed} with social score ${socialScore}; not an approval`,
    });
  } else if (socialSignals === 'score' && socialScore !== undefined) {
    // At most 6 points toward the social score. This cannot kill, approve, or waive a filter.
    const delta = clamp(socialScore - quantitative, -6, 6);
    score = clamp(quantitative + delta, 0, 100);
    const signed = `${delta >= 0 ? '+' : ''}${round(delta, 2)}`;
    factors.push({
      name: 'social',
      raw: 0,
      weight: 0,
      note: `nudged ${signed} toward social score ${socialScore}; not an approval`,
    });
  }
  if (snap.migrationReady === true) {
    factors.push({
      name: 'migration',
      raw: 0,
      weight: 0,
      note: 'curve complete and LP present; not an approval',
    });
  }

  return { agent: 'analyst', mint: candidate.mint, symbol: candidate.symbol, score: round(score, 2), factors };
}

/**
 * Small quantitative nudges. Each one is zero when its input is unknown.
 * They cannot approve a mint and they cannot waive a kill. A dev sale only subtracts.
 */
function contextFactors(snap: SecuritySnapshot, factors: AnalystView['factors']): number {
  let nudge = 0;
  if (isFiniteNumber(snap.ageSec)) {
    const ageNudge = round(clamp(((86_400 - snap.ageSec) / 86_400) * 3, -3, 3), 2);
    nudge += ageNudge;
    factors.push({
      name: 'relativeAge',
      raw: ageNudge / 100,
      weight: 0,
      note: `age ${snap.ageSec}s versus a one-day window; nudge ${signed(ageNudge)}`,
    });
  }
  if (isFiniteNumber(snap.volume5mUsd) && isFiniteNumber(snap.volume24hUsd) && snap.volume24hUsd > 0) {
    const pace = snap.volume24hUsd / 288;
    const share = pace > 0 ? snap.volume5mUsd / pace : 0;
    const volumeNudge = round(clamp((share - 1) * 1.5, -3, 3), 2);
    nudge += volumeNudge;
    factors.push({
      name: 'relativeVolume',
      raw: volumeNudge / 100,
      weight: 0,
      note: `5m volume is ${round(share, 2)}x an even daily pace; nudge ${signed(volumeNudge)}`,
    });
  }
  if (isFiniteNumber(snap.top10HolderPct)) {
    const holderNudge = round(clamp((20 - snap.top10HolderPct) / 10, -2, 2), 2);
    nudge += holderNudge;
    factors.push({
      name: 'holderDistribution',
      raw: holderNudge / 100,
      weight: 0,
      note: `top 10 hold ${snap.top10HolderPct}%; nudge ${signed(holderNudge)}`,
    });
  }
  if (isFiniteNumber(snap.devSoldPct) && snap.devSoldPct > 0) {
    const penalty = round(Math.min(8, snap.devSoldPct / 10), 2);
    nudge -= penalty;
    factors.push({
      name: 'devSold',
      raw: penalty / 100,
      weight: 0,
      note: `dev sold ${snap.devSoldPct}% of the first observed balance; penalty ${penalty}. Not a kill`,
    });
  }
  return round(nudge, 2);
}

function signed(value: number): string {
  return `${value >= 0 ? '+' : ''}${value}`;
}
