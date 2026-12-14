/**
 * Per-source circuit breaker. Three failures open the circuit for two minutes.
 * An open source is skipped instead of called. One try is allowed after the window.
 */
export class SourceBreaker {
  private readonly rows = new Map<string, { failures: number; openedAt?: number }>();

  constructor(
    private readonly failuresToOpen = 3,
    private readonly openMs = 120_000,
  ) {}

  allow(source: string, now: number): boolean {
    const row = this.rows.get(source);
    if (row?.openedAt === undefined) return true;
    if (now - row.openedAt >= this.openMs) {
      row.openedAt = undefined;
      return true;
    }
    return false;
  }

  success(source: string): void {
    this.rows.delete(source);
  }

  failure(source: string, now: number): void {
    const row = this.rows.get(source) ?? { failures: 0 };
    row.failures += 1;
    if (row.failures >= this.failuresToOpen) row.openedAt ??= now;
    this.rows.set(source, row);
  }

  snapshot(now: number): Array<{ source: string; failures: number; state: 'open' | 'closed'; openForMs: number }> {
    return [...this.rows.entries()].map(([source, row]) => {
      const openForMs = row.openedAt === undefined ? 0 : Math.max(0, now - row.openedAt);
      const state = row.openedAt !== undefined && openForMs < this.openMs ? 'open' : 'closed';
      return { source, failures: row.failures, state, openForMs };
    });
  }
}
