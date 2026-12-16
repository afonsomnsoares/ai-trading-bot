/**
 * A round trip that returns less than half the probe is a trap.
 * The caller quotes a small WSOL buy, then quotes selling the tokens that buy would receive.
 * `spentRaw` is the WSOL that went in. `soldRaw` is the WSOL the sell quote would return.
 * Neither quote is broadcast. Two sequential HTTP quotes add about two round trips of latency.
 */
export function honeypotFromRoundTrip(input: { spentRaw: string; soldRaw: string }): 'clean' | 'trap' {
  const spent = BigInt(input.spentRaw);
  const sold = BigInt(input.soldRaw);
  return sold * 2n < spent ? 'trap' : 'clean';
}

/**
 * Balanced and early always probe, even when the flag says off.
 * Conservative probes only when the flag is require.
 * The probe is two Jupiter quotes of 0.01 SOL. It is not an RPC call, and it is skipped when another hard rule already fails.
 */
export function honeypotRequired(filters: {
  honeypot: 'off' | 'require';
  profile: 'conservative' | 'balanced' | 'early' | 'research';
}): boolean {
  return filters.honeypot === 'require' || filters.profile === 'balanced' || filters.profile === 'early';
}
