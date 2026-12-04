import type { AppConfig } from '../config.js';
import type { FilterVerdict, SecuritySnapshot, TokenCandidate } from '../types.js';

/**
 * Hard kills. Analyst and Executor never receive a killed mint.
 * Mint authority, freeze authority, and LP status cannot be turned off in config.
 * Unknown data is a kill. A missing field is not treated as a pass.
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

  if (snap.lpBurnedOrLocked === undefined) {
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

  if (snap.bundlePct === undefined) {
    kill('max_bundle_pct', 'bundle percent unknown; fail closed');
  } else if (snap.bundlePct > filters.maxBundlePct) {
    kill('max_bundle_pct', `bundle ${snap.bundlePct}% > ${filters.maxBundlePct}%`);
  } else observations.push(snap.bundleEvidence ?? `bundle ${snap.bundlePct}%`);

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

  if (snap.bondingProgressPct !== undefined) {
    const progress = snap.bondingComplete ? 'complete' : `${Math.round(snap.bondingProgressPct)}%`;
    observations.push(`bonding curve ${progress}; this is not LP burn proof`);
  }
  if (filters.socialSignals === 'observe') {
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
