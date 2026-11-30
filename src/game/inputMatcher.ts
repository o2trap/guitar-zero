/**
 * Matches player strum timestamps to the level's scored targets
 * (`LevelChart.strums`; any `{time}` objects work).
 *
 * - All times are SONG time; the caller has already applied latency correction.
 * - Each target can be judged once (hit or miss).
 * - A hit judges the nearest un-judged target whose Good window contains it.
 *   A hit with no target in range is a "ghost" hit and returns `null`
 *   (no penalty; the UI may play a dull click).
 * - `tick(songTime)` turns targets whose Good window has fully passed
 *   (songTime > time + good) into misses and returns them.
 * - Each result carries BOTH tracks (see `scoring.ts` / `judgeStrum`):
 *   the strum timing judgement and, for `isChange` strums, the chord-change
 *   judgement. `chordOk` (stage 3, mic): true = right chord, false = wrong chord
 *   (strum capped at Good, change Missed), undefined = tap mode (timing only,
 *   `chordChecked: false`).
 * - Pass results straight to `ScoreKeeper.register(result)`.
 * - `total` = number of targets with a finite time (= strums.length for valid charts).
 *
 * Indices reported (`MatchResult.index`) are indices into the ORIGINAL array
 * passed to the constructor, so they can be handed straight to
 * `Highway3D.markJudged()` (which takes indices into `level.strums`).
 */
import type { StrumNote, TimingWindows } from '../types';
import { judgeStrum, missedStrum, type StrumJudgement } from './scoring';

export interface Timed {
  time: number;
  /** Chord-change target too (StrumNote.isChange). Missing = false. */
  isChange?: boolean;
}

export interface MatchResult<T extends Timed = StrumNote> extends StrumJudgement {
  /** Index into the original targets array. */
  index: number;
  note: T;
  /** hitTime − targetTime in seconds (negative = early). NaN for tick misses. */
  delta: number;
}

interface Slot<T> {
  index: number;
  note: T;
  done: boolean;
}

const EPS = 1e-9;

export class InputMatcher<T extends Timed = StrumNote> {
  private readonly slots: Slot<T>[];
  private readonly windows: TimingWindows;
  /** All slots before this index are resolved. */
  private cursor = 0;
  private resolved = 0;

  constructor(notes: readonly T[], windows: TimingWindows) {
    this.windows = { perfect: windows.perfect, good: windows.good };
    this.slots = notes
      .map((note, index) => ({ index, note, done: false }))
      .filter((s) => Number.isFinite(s.note.time))
      .sort((a, b) => a.note.time - b.note.time || a.index - b.index);
  }

  /** Number of strum targets. */
  get total(): number { return this.slots.length; }
  /** Number of chord-change targets. */
  get changeTotal(): number { return this.slots.reduce((n, s) => n + (s.note.isChange ? 1 : 0), 0); }
  /** Number of targets already judged. */
  get judgedCount(): number { return this.resolved; }
  get isDone(): boolean { return this.resolved >= this.slots.length; }

  /** Whether the target at original index `index` has been judged. */
  isJudged(index: number): boolean {
    const s = this.slots.find((x) => x.index === index);
    return s ? s.done : false;
  }

  /**
   * Register a strum at `songTime`. `chordOk`: true/false from chord detection,
   * undefined in tap mode. Returns the judged target, or `null` when no
   * un-judged target's Good window contains the hit (ghost strum).
   */
  hit(songTime: number, chordOk?: boolean): MatchResult<T> | null {
    if (!Number.isFinite(songTime)) return null;
    const good = this.windows.good;
    let best: Slot<T> | null = null;
    let bestAbs = Infinity;
    for (let i = this.cursor; i < this.slots.length; i++) {
      const s = this.slots[i];
      const d = songTime - s.note.time;
      if (d < -good - EPS) break; // sorted: later targets are even further away
      if (s.done) continue;
      const a = Math.abs(d);
      if (a <= good + EPS && a < bestAbs) {
        best = s;
        bestAbs = a;
      }
    }
    if (!best) return null;

    const delta = songTime - best.note.time;
    this.resolve(best);
    return { ...judgeStrum(delta, this.windows, !!best.note.isChange, chordOk), index: best.index, note: best.note, delta };
  }

  /** Mark every target whose Good window has passed as Miss. Returns the newly missed ones. */
  tick(songTime: number): MatchResult<T>[] {
    const out: MatchResult<T>[] = [];
    const good = this.windows.good;
    for (let i = this.cursor; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (songTime <= s.note.time + good + EPS) break;
      if (!s.done) {
        this.resolve(s);
        out.push({ ...missedStrum(!!s.note.isChange), index: s.index, note: s.note, delta: Number.NaN });
      }
    }
    return out;
  }

  /** Clear all judgements (e.g. restart). */
  reset(): void {
    for (const s of this.slots) s.done = false;
    this.cursor = 0;
    this.resolved = 0;
  }

  private resolve(s: Slot<T>): void {
    s.done = true;
    this.resolved++;
    while (this.cursor < this.slots.length && this.slots[this.cursor].done) this.cursor++;
  }
}
