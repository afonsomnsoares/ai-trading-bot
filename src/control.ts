import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Two different stops:
 * - pause: no new entries; protective exits still run
 * - kill: sticky file; the loop stops and will not exit or enter until a human clears it
 * Ctrl-C is an in-memory stop for this process only. It does not write the kill file.
 */
export class ControlPlane {
  private memoryStop: string | undefined;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  kill(reason: string): void {
    writeFileSync(path.join(this.dir, 'KILL'), `${new Date().toISOString()} ${reason}\n`);
  }

  pause(reason: string): void {
    writeFileSync(path.join(this.dir, 'PAUSE'), `${new Date().toISOString()} ${reason}\n`);
  }

  resume(): void {
    rmSync(path.join(this.dir, 'PAUSE'), { force: true });
  }

  /**
   * Clearing a kill is deliberate. The CLI requires --i-mean-it.
   * This does not close positions. The kill switch only stops the process from sending more transactions.
   */
  resetKill(): void {
    rmSync(path.join(this.dir, 'KILL'), { force: true });
  }

  requestStop(reason: string): void {
    this.memoryStop = reason;
  }

  isKilled(): boolean {
    return existsSync(path.join(this.dir, 'KILL'));
  }

  isPaused(): boolean {
    return existsSync(path.join(this.dir, 'PAUSE'));
  }

  shouldStopLoop(): boolean {
    return this.isKilled() || this.memoryStop !== undefined;
  }

  entriesBlocked(): boolean {
    return this.shouldStopLoop() || this.isPaused();
  }

  isMemoryStopped(): boolean {
    return this.memoryStop !== undefined;
  }

  /**
   * Pause never blocks stops. A process shutdown does.
   * freeze also blocks stops. stops and flatten keep them available while the kill file is set.
   */
  exitsBlocked(onKill: 'freeze' | 'stops' | 'flatten' = 'freeze'): boolean {
    if (this.memoryStop !== undefined) return true;
    if (!this.isKilled()) return false;
    return onKill === 'freeze';
  }

  killReason(): string | undefined {
    if (!this.isKilled()) return this.memoryStop;
    try {
      return readFileSync(path.join(this.dir, 'KILL'), 'utf8').trim();
    } catch {
      return 'killed';
    }
  }
}
