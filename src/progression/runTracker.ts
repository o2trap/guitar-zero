/**
 * Collects the run facts progression needs that the engine doesn't report: the slowest
 * practice speed used and the seconds actually spent playing (pauses, count-ins and
 * YouTube waits excluded). Fed from the engine's onState / onPractice callbacks.
 */
export class RunTracker {
  private _minSpeed = 1;
  private playingSince: number | null = null;
  private played = 0;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  get minSpeed(): number {
    return this._minSpeed;
  }

  speed(rate: number): void {
    if (Number.isFinite(rate) && rate > 0) this._minSpeed = Math.min(this._minSpeed, rate);
  }

  state(s: string): void {
    const t = this.now();
    if (s === 'playing') {
      if (this.playingSince === null) this.playingSince = t;
    } else if (this.playingSince !== null) {
      this.played += t - this.playingSince;
      this.playingSince = null;
    }
  }

  /** Seconds played so far. */
  playedSec(): number {
    const live = this.playingSince !== null ? this.now() - this.playingSince : 0;
    return Math.max(0, (this.played + live) / 1000);
  }
}
