import type { AppConfig } from '../config.js';
import { honeypotRequired } from '../sources/honeypot.js';
import type { FilterVerdict, SecuritySnapshot, TokenCandidate } from '../types.js';
import { isFiniteNumber } from '../util.js';

/**
 * Hard kills. Analyst and Executor never receive a killed mint.
 * Mint authority, freeze authority, and LP status cannot be turned off in config.
 * Unknown data is a kill. A missing field is not treated as a pass.
 * Honeypot, dev hold, transfer tax, and block0 snipers kill only when that check is enabled.
 * Unknown stays a kill for an enabled check. A disabled check does not kill.
 */
export function applyFilters(
  candidate: TokenCandidate,
  snap: SecuritySnapshot,
  filters: AppConfig['filters'],
): FilterVerdict {
  const failures: FilterVerdict['failures'] = [];
  const observations: string[] = [];
  const kill = (rule: string, reason: string) => failures.push({ rule, reason });

  if (!snap.mintValid) kill('mint_valid', 'mint is missing or not a Solana address');

  if (snap.mintAuthority === undefined) kill('mint_authority_revoked', 'mint authority unknown; fail closed');
  else if (snap.mintAuthority !== null) kill('mint_authority_revoked', `mint authority still active (${snap.mintAuthority})`);
  else observations.push('mint authority revoked');

  if (snap.freezeAuthority === undefined) kill('freeze_authority_revoked', 'freeze authority unknown; fail closed');
  else if (snap.freezeAuthority !== null) kill('freeze_authority_revoked', `freeze authority still active (${snap.freezeAuthority})`);
  else observations.push('freeze authority revoked');

  if (snap.decimals === undefined) kill('decimals_known', 'decimals unknown; fail closed');
  else if (snap.decimals < 0 || snap.decimals > 9) kill('decimals_known', `decimals ${snap.decimals} outside 0-9`);
  else observations.push(`decimals ${snap.decimals}`);

  // An open curve with unknown LP can pass this one rule. A completed curve, a known
  // unlocked LP, and every other kill still stand. conservative keeps the LP kill
  // unless curveEntry is allow. balanced waits for progress. early allows the open curve.
  const curveEntryOpen = curveIsOpen(filters, snap);
  if (curveEntryOpen) {
    observations.push(curveNote(filters));
  } else if (snap.lpBurnedOrLocked === undefined) {
    kill('lp_burned_or_locked', 'no evidence the LP is burned or locked; fail closed');
  } else if (!snap.lpBurnedOrLocked) {
    kill('lp_burned_or_locked', snap.lpEvidence ?? 'LP is not burned or locked');
  } else {
    observations.push(snap.lpEvidence ?? 'LP burned or locked');
  }

  if (snap.liquidityUsd === undefined) kill('min_liquidity', 'liquidity unknown; fail closed');
  else if (snap.liquidityUsd < filters.minLiquidityUsd) {
    kill('min_liquidity', `liquidity $${snap.liquidityUsd} < $${filters.minLiquidityUsd}`);
  } else observations.push(`liquidity $${snap.liquidityUsd}`);

  if (snap.top10HolderPct === undefined) kill('max_top10_holders', 'top-10 holder percent unknown; fail closed');
  else if (snap.top10HolderPct > filters.maxTop10HolderPct) {
    kill('max_top10_holders', `top 10 hold ${snap.top10HolderPct}% > ${filters.maxTop10HolderPct}%`);
  } else observations.push(`top 10 hold ${snap.top10HolderPct}%`);

  const bundleCap = bundleCapFor(filters);
  if (snap.bundlePct === undefined) {
    kill('max_bundle_pct', 'bundle percent unknown; fail closed');
  } else if (snap.bundlePct > bundleCap) {
    kill('max_bundle_pct', `bundle ${snap.bundlePct}% > ${bundleCap}%`);
  } else observations.push(snap.bundleEvidence ?? `bundle ${snap.bundlePct}%`);

  if (filters.bundleStrict) {
    if (snap.clusterScore === undefined) {
      kill('bundle_cluster', 'cluster score unknown; fail closed');
    } else if (snap.clusterScore >= filters.bundleStrictScore) {
      kill('bundle_cluster', snap.clusterEvidence ?? `cluster score ${snap.clusterScore} >= ${filters.bundleStrictScore}`);
    } else observations.push(snap.clusterEvidence ?? `cluster score ${snap.clusterScore}`);
  } else if (snap.clusterScore !== undefined && snap.clusterScore >= 40 && snap.clusterScore < filters.bundleStrictScore) {
    observations.push(snap.clusterEvidence ?? `cluster score ${snap.clusterScore}; below the kill`);
  }

  if (snap.volume5mUsd === undefined) kill('min_volume', '5-minute volume unknown; fail closed');
  else if (snap.volume5mUsd < filters.minVolume5mUsd) {
    kill('min_volume', `5m volume $${snap.volume5mUsd} < $${filters.minVolume5mUsd}`);
  } else observations.push(`5m volume $${snap.volume5mUsd}`);

  if (snap.ageSec === undefined) kill('token_age', 'token age unknown; fail closed');
  else if (snap.ageSec < filters.minTokenAgeSec) kill('token_age', `age ${snap.ageSec}s is under the minimum`);
  else if (snap.ageSec > filters.maxTokenAgeSec) kill('token_age', `age ${snap.ageSec}s is over the maximum`);
  else observations.push(`age ${snap.ageSec}s`);

  if (filters.minUniqueBuyers > 0) {
    if (snap.uniqueBuyers5m === undefined) kill('min_unique_buyers', 'unique buyers unknown; fail closed');
    else if (snap.uniqueBuyers5m < filters.minUniqueBuyers) {
      kill('min_unique_buyers', `unique buyers ${snap.uniqueBuyers5m} < ${filters.minUniqueBuyers}`);
    } else observations.push(`unique buyers ${snap.uniqueBuyers5m}`);
  }

  if (honeypotRequired(filters)) {
    if (snap.honeypot === 'clean') observations.push('honeypot round trip is clean');
    else if (snap.honeypot === 'trap') kill('honeypot', 'round trip quote is a trap');
    else kill('honeypot', 'round trip quote unknown; fail closed');
  }

  if (filters.devSoldKillPct > 0) {
    if (!isFiniteNumber(snap.devSoldPct)) kill('dev_sold', 'dev sold percent unknown; fail closed');
    else if (snap.devSoldPct >= filters.devSoldKillPct) {
      kill('dev_sold', `dev sold ${snap.devSoldPct}% >= ${filters.devSoldKillPct}%`);
    } else observations.push(`dev sold ${snap.devSoldPct}%`);
  }

  if (filters.maxDevHoldPct > 0) {
    if (!isFiniteNumber(snap.devHoldPct)) kill('max_dev_hold', 'dev hold unknown; fail closed');
    else if (snap.devHoldPct > filters.maxDevHoldPct) {
      kill('max_dev_hold', `dev holds ${snap.devHoldPct}% > ${filters.maxDevHoldPct}%`);
    } else observations.push(`dev holds ${snap.devHoldPct}%`);
  }

  if (filters.maxTransferTaxPct > 0) {
    if (!isFiniteNumber(snap.transferTaxPct)) kill('max_transfer_tax', 'transfer tax unknown; fail closed');
    else if (snap.transferTaxPct > filters.maxTransferTaxPct) {
      kill('max_transfer_tax', `transfer tax ${snap.transferTaxPct}% > ${filters.maxTransferTaxPct}%`);
    } else observations.push(`transfer tax ${snap.transferTaxPct}%`);
  }

  if (filters.maxBlock0SniperPct > 0) {
    if (!isFiniteNumber(snap.block0SniperPct)) kill('max_block0_snipers', 'block0 sniper percent unknown; fail closed');
    else if (snap.block0SniperPct > filters.maxBlock0SniperPct) {
      kill('max_block0_snipers', `block0 snipers ${snap.block0SniperPct}% > ${filters.maxBlock0SniperPct}%`);
    } else observations.push(`block0 snipers ${snap.block0SniperPct}%`);
  }

  if (snap.bondingProgressPct !== undefined) {
    const progress = snap.bondingComplete ? 'complete' : `${Math.round(snap.bondingProgressPct)}%`;
    observations.push(`bonding curve ${progress}; this is not LP burn proof`);
  }
  if (socialMode(filters) === 'observe') {
    observations.push(snap.socialNote ? 'social link noted; not a filter pass' : 'no social signal; not a kill');
  }

  if (filters.denylist.includes(candidate.mint)) kill('denylist', 'mint is on the denylist');

  return {
    agent: 'filter',
    mint: candidate.mint,
    symbol: candidate.symbol,
    decision: failures.length > 0 ? 'kill' : 'pass',
    failures,
    observations,
  };
}

function curveIsOpen(filters: AppConfig['filters'], snap: SecuritySnapshot): boolean {
  const progress = snap.bondingProgressPct;
  const open = isFiniteNumber(progress) && snap.bondingComplete !== true && snap.lpBurnedOrLocked === undefined;
  if (!open || progress === undefined) return false;
  if (filters.profile === 'early') return true;
  if (filters.profile === 'balanced') return progress >= filters.balancedMinProgressPct;
  return filters.curveEntry === 'allow';
}

function curveNote(filters: AppConfig['filters']): string {
  if (filters.profile === 'early') return 'early profile allows the curve; LP burn is still unproven';
  if (filters.profile === 'balanced') return 'balanced profile allows this curve progress; LP burn is still unproven';
  return 'curve entry is allowed; LP burn is still unproven';
}

/**
 * conservative is off unless the config says observe or score.
 * balanced defaults to observe. early defaults to score.
 * An explicit observe or score always wins, including on conservative.
 * off on balanced or early means the profile default, not a hard off.
 */
export function socialMode(filters: AppConfig['filters']): 'off' | 'observe' | 'score' {
  if (filters.socialSignals === 'observe' || filters.socialSignals === 'score') return filters.socialSignals;
  if (filters.profile === 'early') return 'score';
  if (filters.profile === 'balanced') return 'observe';
  return 'off';
}

export function bundleCapFor(filters: AppConfig['filters']): number {
  if (filters.profile === 'early') return Math.min(filters.maxBundlePct, filters.earlyBundleCapPct);
  if (filters.profile === 'balanced') return Math.min(filters.maxBundlePct, filters.balancedBundleCapPct);
  return filters.maxBundlePct;
}
