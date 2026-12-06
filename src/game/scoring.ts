/**
 * Scoring rules for Guitar Zero — two tracks: STRUM timing and CHORD CHANGES.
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
 * Targets: every `StrumNote` is a strum target (Perfect/Good/Miss on timing).
 * Strums with `isChange: true` are ALSO chord-change targets:
 *   - clean  = strum timing ≥ Good AND chord right (`chordOk === true`).
 *              In stage-1 tap mode `chordOk` is `undefined`: the change is judged
 *              on timing only and flagged `chordChecked: false`.
 *   - missed = timing Miss, or `chordOk === false` (WRONG CHORD).
 * Wrong chord (`chordOk === false`) on any strum caps that strum's timing
 * judgement at Good (the rhythm was right, the chord wasn't). On a change strum
 * it additionally makes the change Missed, which breaks the combo.
 *
 * Points (× combo multiplier, × 2 in Zero Mode):
 *   strum  Perfect 100 / Good 50 / Miss 0 (Miss resets combo)
 *   change clean bonus +150 if timing Perfect, +75 if Good; missed change resets combo.
 * Multiplier: ×1, ×2 from 10 combo, ×4 from 25, ×8 from 50. It is computed from
 * the combo *including* the strum being registered (the 10th consecutive hit
 * already scores ×2) and applies to the strum and its change bonus alike.
 * Combo counts strums (one per hit strum).
 *
 * Accuracy: strumAccuracy = (perfect + 0.5·good) / strums; changes.accuracy =
 * clean / changes. Overall = 0.6·strum + 0.4·change (just strumAccuracy when the
 * chart has no change targets). Grade and stars come from overall.
 *
 * Zero Mode (stage 5): the `zeroMeter` (0..1) fills with streaks —
 *   Perfect +4 %, Good +2 %, clean change +3 %,
 *   +5 % every 10 combo, +5 % every 8 Perfects in a row (Perfect streak),
 *   and drops 10 % on a miss / missed change. It does not fill while Zero Mode runs.
 * When full, `activateZero()` (Z key / gamepad Y / tapping the HUD meter) turns on
 * Zero Mode for `zeroDurationEvents` registered strums (default by level:
 * beginner 8, advanced 12, pro 16 — beginner strums are sparse), doubling every
 * point (strum + change bonus) while the meter drains one notch per strum. Misses
 * don't end it early. The strum that uses the last notch reports `zeroEnded`.
 * The summary reports `zeroActivations` and `zeroBonus` (the extra points the
 * doubling earned, i.e. half of what was scored during Zero Mode), plus
 * `maxCleanStreak` (longest run of clean changes in a row).
 */
import type { ChangeSummary, Difficulty, Grade, Judgement, ScoreSummary, StrumNote, TimingWindows } from '../types';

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
 * Judge a hit by its timing error. `deltaSec` = hitTime − targetTime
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

export type ChangeJudgement = 'clean' | 'missed';

/** Full judgement of one strum target (both tracks). Produced by `judgeStrum` / `InputMatcher`. */
export interface StrumJudgement {
  /** Strum-track judgement (timing, capped at Good on a wrong chord). */
  judgement: Judgement;
  /** Raw timing judgement before any chord cap. */
  timing: Judgement;
  /** Whether this strum is also a chord-change target. */
  isChange: boolean;
  /** Change-track judgement; null when `isChange` is false. */
  change: ChangeJudgement | null;
  /** True when a chord detector supplied `chordOk` for this strum. */
  chordChecked: boolean;
  /** As supplied (undefined in tap mode). */
  chordOk?: boolean;
}

/**
 * Judge one strum on both tracks. `chordOk`: true = right chord, false = wrong
 * chord, undefined = not checked (tap mode → timing only).
 */
export function judgeStrum(
  deltaSec: number,
  windows: TimingWindows,
  isChange: boolean,
  chordOk?: boolean,
): StrumJudgement {
  const timing = judge(deltaSec, windows);
  const judgement: Judgement = chordOk === false && timing === 'perfect' ? 'good' : timing;
  const change: ChangeJudgement | null = isChange ? (timing !== 'miss' && chordOk !== false ? 'clean' : 'missed') : null;
  return { judgement, timing, isChange, change, chordChecked: chordOk !== undefined, chordOk };
}

/** Judgement for a strum whose window passed without a hit. */
export function missedStrum(isChange: boolean): StrumJudgement {
  return { judgement: 'miss', timing: 'miss', isChange, change: isChange ? 'missed' : null, chordChecked: false };
}

export const BASE_POINTS: Readonly<Record<Judgement, number>> = { perfect: 100, good: 50, miss: 0 };
/** Clean-change bonus by strum timing. */
export const CHANGE_BONUS: Readonly<Record<Judgement, number>> = { perfect: 150, good: 75, miss: 0 };
/** Weight of the strum track in overall accuracy (change track = 1 − this). */
export const STRUM_WEIGHT = 0.6;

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

/** Overall accuracy from both tracks (strum only when there are no change targets). */
export function overallAccuracy(strumAccuracy: number, changeAccuracy: number, changeTotal: number): number {
  return changeTotal > 0 ? STRUM_WEIGHT * strumAccuracy + (1 - STRUM_WEIGHT) * changeAccuracy : strumAccuracy;
}

export type StrumCallout = 'PERFECT' | 'GOOD' | 'MISS';
export type ChangeCallout = 'CLEAN CHANGE!' | 'WRONG CHORD' | 'MISSED CHANGE';

export interface RegisterResult {
  /** Total points awarded for this strum (strum + change bonus). */
  points: number;
  strumPoints: number;
  changePoints: number;
  /** Combo after this strum. */
  combo: number;
  /** Multiplier applied (1/2/4/8; Zero Mode not included). */
  multiplier: number;
  /** Strum-track judgement. */
  judgement: Judgement;
  /** Change-track judgement (null if not a change strum). */
  change: ChangeJudgement | null;
  chordChecked: boolean;
  /** True when `chordOk === false` was reported. */
  wrongChord: boolean;
  /** HUD text: strum callout always, change callout for change strums. */
  callouts: { strum: StrumCallout; change: ChangeCallout | null };
  /** True if this strum ended a combo > 0. */
  comboBroken: boolean;
  /** Running total score. */
  score: number;
  /** 0..1 */
  crowd: number;
  /** 0..1 */
  zeroMeter: number;
  zeroActive: boolean;
  /** True if this strum crossed into a higher multiplier (useful for a "combo" sfx). */
  multiplierUp: boolean;
  /** True if this strum used Zero Mode's last notch (play the "Zero Mode over" cue). */
  zeroEnded: boolean;
  /** Extra points Zero Mode added to this strum (0 when inactive). */
  zeroBonus: number;
}

export interface ScoreKeeperOptions {
  /** How many registered strums Zero Mode lasts. Default by level: `ZERO_DURATION`. */
  zeroDurationEvents?: number;
  /** Number of change targets, when the constructor is given a strum COUNT rather than the strums. */
  changeCount?: number;
}

const CROWD_START = 0.5;
const CROWD_GAIN: Record<Judgement, number> = { perfect: 0.03, good: 0.015, miss: 0 };
const CROWD_CLEAN_CHANGE = 0.02;
const CROWD_MISS_PENALTY: Record<Difficulty, number> = { beginner: 0.05, advanced: 0.08, pro: 0.1 };
const ZERO_GAIN: Record<Judgement, number> = { perfect: 0.04, good: 0.02, miss: 0 };
const ZERO_CLEAN_CHANGE = 0.03;
const ZERO_STREAK_BONUS = 0.05; // every 10 combo
const ZERO_PERFECT_STREAK = 8;
const ZERO_PERFECT_STREAK_BONUS = 0.05; // every 8 Perfects in a row
const ZERO_MISS_PENALTY = 0.1;
/** Default Zero Mode length (registered strums) per level. */
export const ZERO_DURATION: Readonly<Record<Difficulty, number>> = { beginner: 8, advanced: 12, pro: 16 };

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

const STRUM_CALLOUT: Record<Judgement, StrumCallout> = { perfect: 'PERFECT', good: 'GOOD', miss: 'MISS' };

export class ScoreKeeper {
  readonly windows: TimingWindows;
  /** Number of strum targets. */
  readonly eventCount: number;
  /** Number of chord-change targets. */
  readonly changeCount: number;
  readonly difficulty: Difficulty;
  readonly zeroDurationEvents: number;

  private _score = 0;
  private _combo = 0;
  private _maxCombo = 0;
  private _perfect = 0;
  private _good = 0;
  private _miss = 0;
  private _clean = 0;
  private _changesMissed = 0;
  private _chordChecked = false;
  private _crowd = CROWD_START;
  private _zeroMeter = 0;
  private _zeroRemaining = 0;
  private _zeroActivations = 0;
  private _zeroBonus = 0;
  private _perfectStreak = 0;
  private _cleanStreak = 0;
  private _maxCleanStreak = 0;

  /**
   * @param strums the level's strums (preferred: counts strum and change targets),
   *               or just the strum count (then pass `opts.changeCount`).
   */
  constructor(strums: readonly Pick<StrumNote, 'isChange'>[] | number, difficulty: Difficulty, opts: ScoreKeeperOptions = {}) {
    if (typeof strums === 'number') {
      this.eventCount = Math.max(0, Math.floor(strums));
      this.changeCount = Math.max(0, Math.floor(opts.changeCount ?? 0));
    } else {
      this.eventCount = strums.length;
      this.changeCount = strums.reduce((n, s) => n + (s.isChange ? 1 : 0), 0);
    }
    this.difficulty = difficulty;
    this.windows = windowsFor(difficulty);
    this.zeroDurationEvents = Math.max(1, Math.floor(opts.zeroDurationEvents ?? ZERO_DURATION[difficulty] ?? ZERO_DURATION.advanced));
  }

  get score(): number { return this._score; }
  get combo(): number { return this._combo; }
  get maxCombo(): number { return this._maxCombo; }
  get multiplier(): number { return multiplierFor(this._combo); }
  get crowd(): number { return this._crowd; }
  get zeroMeter(): number { return this._zeroMeter; }
  get isZeroActive(): boolean { return this._zeroRemaining > 0; }
  /** Registered strums left in the current Zero Mode (0 when inactive). */
  get zeroRemaining(): number { return this._zeroRemaining; }
  get canActivateZero(): boolean { return !this.isZeroActive && this._zeroMeter >= 1; }
  /** Times Zero Mode was triggered this run. */
  get zeroActivations(): number { return this._zeroActivations; }
  /** Extra points earned by Zero Mode's doubling this run. */
  get zeroBonus(): number { return this._zeroBonus; }
  /** Longest run of clean chord changes in a row. */
  get maxCleanStreak(): number { return this._maxCleanStreak; }
  get judgedCount(): number { return this._perfect + this._good + this._miss; }
  get counts(): { perfect: number; good: number; miss: number; cleanChanges: number; missedChanges: number } {
    return {
      perfect: this._perfect, good: this._good, miss: this._miss,
      cleanChanges: this._clean, missedChanges: this._changesMissed,
    };
  }

  /**
   * Register one strum target. Pass an InputMatcher `MatchResult` (or any
   * `StrumJudgement`); a bare `Judgement` is treated as a non-change strum.
   */
  register(input: Judgement | StrumJudgement): RegisterResult {
    const sj: StrumJudgement =
      typeof input === 'string'
        ? { judgement: input, timing: input, isChange: false, change: null, chordChecked: false }
        : input;
    const j = sj.judgement;
    const change = sj.isChange ? (sj.change ?? (j === 'miss' ? 'missed' : 'clean')) : null;
    const prevCombo = this._combo;
    const prevMult = multiplierFor(prevCombo);
    const zeroWasActive = this.isZeroActive;
    const zeroFactor = zeroWasActive ? 2 : 1;
    if (sj.chordChecked) this._chordChecked = true;

    let strumPoints = 0;
    let changePoints = 0;
    let multiplier = 1;
    let crowdDelta = 0;
    let zeroDelta = 0;
    const missPenalty = CROWD_MISS_PENALTY[this.difficulty] ?? 0.08;

    // --- strum track ---
    if (j === 'miss') {
      this._miss++;
      this._combo = 0;
      this._perfectStreak = 0;
      crowdDelta -= missPenalty;
      zeroDelta -= ZERO_MISS_PENALTY;
    } else {
      if (j === 'perfect') {
        this._perfect++;
        this._perfectStreak++;
        if (this._perfectStreak % ZERO_PERFECT_STREAK === 0) zeroDelta += ZERO_PERFECT_STREAK_BONUS;
      } else {
        this._good++;
        this._perfectStreak = 0;
      }
      this._combo++;
      multiplier = multiplierFor(this._combo);
      strumPoints = BASE_POINTS[j] * multiplier * zeroFactor;
      crowdDelta += CROWD_GAIN[j];
      zeroDelta += ZERO_GAIN[j];
      if (this._combo % 10 === 0) zeroDelta += ZERO_STREAK_BONUS;
      // Combo reached by this strum counts toward max even if a missed change resets it below.
      if (this._combo > this._maxCombo) this._maxCombo = this._combo;
    }

    // --- change track ---
    if (change === 'clean') {
      this._clean++;
      this._cleanStreak++;
      if (this._cleanStreak > this._maxCleanStreak) this._maxCleanStreak = this._cleanStreak;
      // Clean implies timing ≥ Good; bonus follows raw timing (a wrong chord can't be clean).
      const timing = sj.timing === 'miss' ? j : sj.timing;
      changePoints = CHANGE_BONUS[timing] * multiplier * zeroFactor;
      crowdDelta += CROWD_CLEAN_CHANGE;
      zeroDelta += ZERO_CLEAN_CHANGE;
    } else if (change === 'missed') {
      this._changesMissed++;
      this._cleanStreak = 0;
      if (j !== 'miss') {
        // Strum was on time but the change failed (wrong chord): still breaks combo.
        this._combo = 0;
        crowdDelta -= missPenalty * 0.75;
        zeroDelta -= ZERO_MISS_PENALTY;
      }
    }

    const points = strumPoints + changePoints;
    this._score += points;
    const zeroBonus = zeroWasActive ? points / 2 : 0;
    this._zeroBonus += zeroBonus;
    this._crowd = clamp01(this._crowd + crowdDelta);
    if (zeroWasActive) {
      this._zeroRemaining--;
      this._zeroMeter = this._zeroRemaining / this.zeroDurationEvents;
    } else {
      this._zeroMeter = clamp01(this._zeroMeter + zeroDelta);
    }

    const wrongChord = sj.chordOk === false;
    let changeCallout: ChangeCallout | null = null;
    if (change === 'clean') changeCallout = 'CLEAN CHANGE!';
    else if (change === 'missed') changeCallout = wrongChord ? 'WRONG CHORD' : 'MISSED CHANGE';

    return {
      points,
      strumPoints,
      changePoints,
      combo: this._combo,
      multiplier,
      judgement: j,
      change,
      chordChecked: sj.chordChecked,
      wrongChord,
      callouts: { strum: STRUM_CALLOUT[j], change: changeCallout },
      comboBroken: prevCombo > 0 && this._combo === 0,
      score: this._score,
      crowd: this._crowd,
      zeroMeter: this._zeroMeter,
      zeroActive: this.isZeroActive,
      multiplierUp: j !== 'miss' && this._combo > 0 && multiplier > prevMult,
      zeroEnded: zeroWasActive && !this.isZeroActive,
      zeroBonus,
    };
  }

  /** Turn on Zero Mode if the meter is full. Returns true if it was activated. */
  activateZero(): boolean {
    if (!this.canActivateZero) return false;
    this._zeroRemaining = this.zeroDurationEvents;
    this._zeroMeter = 1;
    this._zeroActivations++;
    return true;
  }

  /**
   * End-of-song summary. Targets never registered count as misses (strums) and
   * missed changes. `changes.accuracy` is 1 when the chart has no changes
   * (and overall accuracy then equals strumAccuracy).
   */
  summary(): ScoreSummary {
    const total = Math.max(this.eventCount, this.judgedCount);
    const miss = total - this._perfect - this._good;
    const strumAccuracy = total > 0 ? (this._perfect + 0.5 * this._good) / total : 0;
    const changeTotal = Math.max(this.changeCount, this._clean + this._changesMissed);
    const changes: ChangeSummary = {
      clean: this._clean,
      missed: changeTotal - this._clean,
      total: changeTotal,
      accuracy: changeTotal > 0 ? this._clean / changeTotal : 1,
      chordChecked: this._chordChecked,
    };
    const accuracy = total > 0 ? overallAccuracy(strumAccuracy, changes.accuracy, changeTotal) : 0;
    return {
      score: this._score,
      maxCombo: this._maxCombo,
      perfect: this._perfect,
      good: this._good,
      miss,
      total,
      strumAccuracy,
      changes,
      accuracy,
      grade: gradeFor(accuracy),
      stars: starsFor(accuracy),
      zeroActivations: this._zeroActivations,
      zeroBonus: this._zeroBonus,
      maxCleanStreak: this._maxCleanStreak,
    };
  }

  reset(): void {
    this._score = 0;
    this._combo = 0;
    this._maxCombo = 0;
    this._perfect = 0;
    this._good = 0;
    this._miss = 0;
    this._clean = 0;
    this._changesMissed = 0;
    this._chordChecked = false;
    this._crowd = CROWD_START;
    this._zeroMeter = 0;
    this._zeroRemaining = 0;
    this._zeroActivations = 0;
    this._zeroBonus = 0;
    this._perfectStreak = 0;
    this._cleanStreak = 0;
    this._maxCleanStreak = 0;
  }
}
