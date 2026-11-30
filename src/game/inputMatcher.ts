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
 * - `chordOk` (stage 3, mic chord matching): when `false`, the matched target is
 *   consumed according to `wrongChord`:
 *     'miss'      (default) → judged Miss.
 *     'downgrade'           → Perfect becomes Good, Good becomes Miss.
 *   Omitted / `true` → timing-only judgement (stage 1 keyboard / tap strum).
 * - `total` = number of targets with a finite time (= strums.length for valid charts).
 *
 * Indices reported (`MatchResult.index`) are indices into the ORIGINAL array
 * passed to the constructor, so they can be handed straight to
 * `Highway3D.markJudged()` (which takes indices into `level.strums`).
 */
import type { Judgement, StrumNote, TimingWindows } from '../types';
import { judge } from './scoring';

export interface Timed {
  time: number;
}

export interface MatchResult<T extends Timed = StrumNote> {
  /** Index into the original targets array. */
  index: number;
  note: T;
  judgement: Judgement;
  /** hitTime − targetTime in seconds (negative = early). NaN for tick misses. */
  delta: number;
}

export interface InputMatcherOptions {
  /** What a wrong chord (`chordOk === false`) does. Default 'miss'. */
  wrongChord?: 'miss' | 'downgrade';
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
  private readonly wrongChord: 'miss' | 'downgrade';
  /** All slots before this index are resolved. */
  private cursor = 0;
  private resolved = 0;

  constructor(notes: readonly T[], windows: TimingWindows, opts: InputMatcherOptions = {}) {
    this.windows = { perfect: windows.perfect, good: windows.good };
    this.wrongChord = opts.wrongChord ?? 'miss';
    this.slots = notes
      .map((note, index) => ({ index, note, done: false }))
      .filter((s) => Number.isFinite(s.note.time))
      .sort((a, b) => a.note.time - b.note.time || a.index - b.index);
  }

  /** Number of scored targets. */
  get total(): number { return this.slots.length; }
  /** Number of targets already judged. */
  get judgedCount(): number { return this.resolved; }
  get isDone(): boolean { return this.resolved >= this.slots.length; }

  /** Whether the target at original index `index` has been judged. */
  isJudged(index: number): boolean {
    const s = this.slots.find((x) => x.index === index);
    return s ? s.done : false;
  }

  /**
   * Register a strum at `songTime`. Returns the judged target, or `null` when no
   * un-judged target's Good window contains the hit.
   */
  hit(songTime: number, chordOk = true): MatchResult<T> | null {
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
    let j = judge(delta, this.windows);
    if (!chordOk) {
      if (this.wrongChord === 'miss') j = 'miss';
      else j = j === 'perfect' ? 'good' : 'miss';
    }
    this.resolve(best);
    return { index: best.index, note: best.note, judgement: j, delta };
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
        out.push({ index: s.index, note: s.note, judgement: 'miss', delta: Number.NaN });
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
