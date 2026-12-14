import type { AnalystView } from '../types.js';
import { asRecord, clamp, num, round, str } from '../util.js';

/** The model is not allowed to move a score by more than this, even if config is wrong. */
export const ABSOLUTE_MAX_AI_ADJUSTMENT = 15;

export function parseAiAdjustment(
  text: string,
  maxAdjustment: number,
): { adjustment: number; reason: string } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]) as unknown;
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  const adjustment = num(record?.adjustment);
  if (adjustment === undefined) return null;
  const cap = Math.min(ABSOLUTE_MAX_AI_ADJUSTMENT, Math.abs(maxAdjustment));
  return {
    adjustment: round(clamp(adjustment, -cap, cap), 2),
    reason: (str(record?.reason) ?? 'no reason given').slice(0, 280),
  };
}

/**
 * Adds a clamped nudge to the quantitative score.
 * The result has no approval field. A hard kill never reaches this function.
 */
export function withAiAdjustment(
  view: AnalystView,
  adjustment: number,
  maxAdjustment: number,
  reason: string,
): AnalystView {
  const cap = Math.min(ABSOLUTE_MAX_AI_ADJUSTMENT, Math.abs(maxAdjustment));
  const applied = round(clamp(adjustment, -cap, cap), 2);
  const base = view.baseScore ?? view.score;
  const note = `${applied >= 0 ? '+' : ''}${applied}: ${reason.slice(0, 180)}`;
  return {
    agent: 'analyst',
    mint: view.mint,
    symbol: view.symbol,
    baseScore: base,
    aiAdjustment: applied,
    aiReason: reason.slice(0, 280),
    score: round(clamp(base + applied, 0, 100), 2),
    factors: [
      ...view.factors.filter((factor) => factor.name !== 'aiAdjustment'),
      { name: 'aiAdjustment', raw: applied / 100, weight: 0, note },
    ],
  };
}
