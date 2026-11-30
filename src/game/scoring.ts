/**
 * Scoring rules for Guitar Zero.
 *
 * Timing windows (half-widths, i.e. ±):
 *   beginner — Perfect ±150 ms, Good ±300 ms. Learners are still finding the
 *              chord shape while strumming (and strums are sparse), so we are generous.
 *   advanced — Perfect ±90 ms,  Good ±180 ms. Roughly "on the beat" at 120 bpm
 *              (one 16th note = 125 ms).
 *   pro      — Perfect ±50 ms,  Good ±110 ms. Tight, but still above typical
 *              browser input/audio jitter (~10–20 ms). Pro has 8th-note strums
 *              (~170 ms apart at 180 bpm); neighbouring Good windows may touch,
 *              and the matcher always picks the nearest un-hit strum.
 *
 * Scored targets are the level's STRUMS (`LevelChart.strums`), so construct
 * `new ScoreKeeper(level.strums.length, difficulty)`.
 *
 * Multiplier: ×1, ×2 from 10 combo, ×4 from 25, ×8 from 50. The multiplier is
 * computed from the combo *including* the hit being registered, so the 10th
 * consecutive hit already scores ×2.
 *
 * Zero Mode: the `zeroMeter` (0..1) fills with hits (Perfect +4 %, Good +2 %,
 * +5 % bonus every 10 combo) and drops 10 % on a miss. When full,
 * `activateZero()` turns on Zero Mode for `zeroDurationEvents` judged events,
 * during which points are doubled and the meter drains to 0.
 */
import type { Difficulty, Grade, Judgement, ScoreSummary, TimingWindows } from '../types';

const WINDOWS: Record<Difficulty, TimingWindows> = {
  beginner: { perfect: 0.15, good: 0.3 },
  advanced: { perfect: 0.09, good: 0.18 },
  pro: { perfect: 0.05, good: 0.11 },
};

/** Timing windows (seconds, half-widths) for a difficulty. Returns a fresh copy. */
export function windowsFor(d: Difficulty): TimingWindows {
  const w = WINDOWS[d] ?? WINDOWS.advanced;
  return { perfect: w.perfect, good: w.good };
}

/**
 * Judge a hit by its timing error. `deltaSec` = hitTime − eventTime
 * (negative = early, positive = late). Boundaries are inclusive.
 */
export function judge(deltaSec: number, windows: TimingWindows): Judgement {
  if (!Number.isFinite(deltaSec)) return 'miss';
  const a = Math.abs(deltaSec);
  // Tiny epsilon so values like 0.05 computed from float arithmetic still land inside.
  const eps = 1e-9;
  if (a <= windows.perfect + eps) return 'perfect';
  if (a <= windows.good + eps) return 'good';
  return 'miss';
}

export const BASE_POINTS: Readonly<Record<Judgement, number>> = { perfect: 100, good: 50, miss: 0 };

/** Combo thresholds, highest first. */
export const MULTIPLIER_STEPS: ReadonlyArray<{ combo: number; multiplier: number }> = [
  { combo: 50, multiplier: 8 },
  { combo: 25, multiplier: 4 },
  { combo: 10, multiplier: 2 },
];

export function multiplierFor(combo: number): number {
  for (const s of MULTIPLIER_STEPS) if (combo >= s.combo) return s.multiplier;
  return 1;
}

export function gradeFor(acc: number): Grade {
  if (acc >= 0.95) return 'S';
  if (acc >= 0.85) return 'A';
  if (acc >= 0.7) return 'B';
  return 'C';
}

/** 5 ≥ 95 %, 4 ≥ 85 %, 3 ≥ 70 %, 2 ≥ 50 %, else 1. */
export function starsFor(acc: number): number {
  if (acc >= 0.95) return 5;
  if (acc >= 0.85) return 4;
  if (acc >= 0.7) return 3;
  if (acc >= 0.5) return 2;
  return 1;
}

export interface RegisterResult {
  /** Points awarded for this judgement (after multiplier and Zero Mode). */
  points: number;
  /** Combo after this judgement. */
  combo: number;
  /** Multiplier applied to this judgement (1/2/4/8; Zero Mode not included). */
  multiplier: number;
  judgement: Judgement;
  /** Running total score. */
  score: number;
  /** 0..1 */
  crowd: number;
  /** 0..1 */
  zeroMeter: number;
  zeroActive: boolean;
  /** True if this judgement crossed into a higher multiplier (useful for a "combo" sfx). */
  multiplierUp: boolean;
}

export interface ScoreKeeperOptions {
  /** How many judged events Zero Mode lasts. Default 16. */
  zeroDurationEvents?: number;
}

const CROWD_START = 0.5;
const CROWD_GAIN: Record<Judgement, number> = { perfect: 0.03, good: 0.015, miss: 0 };
const CROWD_MISS_PENALTY: Record<Difficulty, number> = { beginner: 0.05, advanced: 0.08, pro: 0.1 };
const ZERO_GAIN: Record<Judgement, number> = { perfect: 0.04, good: 0.02, miss: 0 };
const ZERO_STREAK_BONUS = 0.05; // every 10 combo
const ZERO_MISS_PENALTY = 0.1;
const DEFAULT_ZERO_DURATION = 16;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class ScoreKeeper {
  readonly windows: TimingWindows;
  /** Number of scored targets (strums). */
  readonly eventCount: number;
  readonly difficulty: Difficulty;
  readonly zeroDurationEvents: number;

  private _score = 0;
  private _combo = 0;
  private _maxCombo = 0;
  private _perfect = 0;
  private _good = 0;
  private _miss = 0;
  private _crowd = CROWD_START;
  private _zeroMeter = 0;
  private _zeroRemaining = 0;

  constructor(eventCount: number, difficulty: Difficulty, opts: ScoreKeeperOptions = {}) {
    this.eventCount = Math.max(0, Math.floor(eventCount));
    this.difficulty = difficulty;
    this.windows = windowsFor(difficulty);
    this.zeroDurationEvents = Math.max(1, Math.floor(opts.zeroDurationEvents ?? DEFAULT_ZERO_DURATION));
  }

  get score(): number { return this._score; }
  get combo(): number { return this._combo; }
  get maxCombo(): number { return this._maxCombo; }
  get multiplier(): number { return multiplierFor(this._combo); }
  get crowd(): number { return this._crowd; }
  get zeroMeter(): number { return this._zeroMeter; }
  get isZeroActive(): boolean { return this._zeroRemaining > 0; }
  /** Judged events left in the current Zero Mode (0 when inactive). */
  get zeroRemaining(): number { return this._zeroRemaining; }
  get canActivateZero(): boolean { return !this.isZeroActive && this._zeroMeter >= 1; }
  get judgedCount(): number { return this._perfect + this._good + this._miss; }
  get counts(): { perfect: number; good: number; miss: number } {
    return { perfect: this._perfect, good: this._good, miss: this._miss };
  }

  register(j: Judgement): RegisterResult {
    const prevMult = multiplierFor(this._combo);
    const zeroWasActive = this.isZeroActive;
    let points = 0;
    let multiplier = 1;

    if (j === 'miss') {
      this._miss++;
      this._combo = 0;
      this._crowd = clamp01(this._crowd - (CROWD_MISS_PENALTY[this.difficulty] ?? 0.08));
      if (!zeroWasActive) this._zeroMeter = clamp01(this._zeroMeter - ZERO_MISS_PENALTY);
    } else {
      if (j === 'perfect') this._perfect++;
      else this._good++;
      this._combo++;
      if (this._combo > this._maxCombo) this._maxCombo = this._combo;
      multiplier = multiplierFor(this._combo);
      points = BASE_POINTS[j] * multiplier * (zeroWasActive ? 2 : 1);
      this._score += points;
      this._crowd = clamp01(this._crowd + CROWD_GAIN[j]);
      if (!zeroWasActive) {
        let gain = ZERO_GAIN[j];
        if (this._combo % 10 === 0) gain += ZERO_STREAK_BONUS;
        this._zeroMeter = clamp01(this._zeroMeter + gain);
      }
    }

    if (zeroWasActive) {
      this._zeroRemaining--;
      this._zeroMeter = this._zeroRemaining / this.zeroDurationEvents;
    }

    return {
      points,
      combo: this._combo,
      multiplier,
      judgement: j,
      score: this._score,
      crowd: this._crowd,
      zeroMeter: this._zeroMeter,
      zeroActive: this.isZeroActive,
      multiplierUp: j !== 'miss' && multiplier > prevMult,
    };
  }

  /** Turn on Zero Mode if the meter is full. Returns true if it was activated. */
  activateZero(): boolean {
    if (!this.canActivateZero) return false;
    this._zeroRemaining = this.zeroDurationEvents;
    this._zeroMeter = 1;
    return true;
  }

  /**
   * End-of-song summary. `total` is the strum count (or the number of
   * judgements if more were registered); events never registered count as misses.
   */
  summary(): ScoreSummary {
    const total = Math.max(this.eventCount, this.judgedCount);
    const miss = total - this._perfect - this._good;
    const accuracy = total > 0 ? (this._perfect + 0.5 * this._good) / total : 0;
    return {
      score: this._score,
      maxCombo: this._maxCombo,
      perfect: this._perfect,
      good: this._good,
      miss,
      total,
      accuracy,
      grade: gradeFor(accuracy),
      stars: starsFor(accuracy),
    };
  }

  reset(): void {
    this._score = 0;
    this._combo = 0;
    this._maxCombo = 0;
    this._perfect = 0;
    this._good = 0;
    this._miss = 0;
    this._crowd = CROWD_START;
    this._zeroMeter = 0;
    this._zeroRemaining = 0;
  }
}
