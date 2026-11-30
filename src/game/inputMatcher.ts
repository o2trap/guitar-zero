/**
 * Matches player "strum" timestamps to chart events.
 *
 * - All times are SONG time; the caller has already applied latency correction.
 * - Each event can be judged once (hit or miss).
 * - A hit judges the nearest un-judged event whose Good window contains it.
 *   A hit with no event in range is a "ghost" hit and returns `null`
 *   (no penalty; the UI may play a dull click).
 * - `tick(songTime)` turns events whose Good window has fully passed
 *   (songTime > event.time + good) into misses and returns them.
 * - `chordOk` (stage 3, mic chord matching): when `false`, the matched event is
 *   consumed according to `wrongChord`:
 *     'miss'      (default) → judged Miss.
 *     'downgrade'           → Perfect becomes Good, Good becomes Miss.
 *   Omitted / `true` → timing-only judgement (stage 1 keyboard / tap strum).
 * - Events labelled 'N' (no chord) are not playable and are ignored.
 *
 * Indices reported (`MatchResult.index`) are indices into the ORIGINAL array
 * passed to the constructor, so they can be handed straight to
 * `Highway3D.markJudged()` when the same array was passed to `setChart()`.
 */
import type { ChordEvent, Judgement, TimingWindows } from '../types';
import { judge } from './scoring';

export interface MatchResult {
  /** Index into the original events array. */
  index: number;
  event: ChordEvent;
  judgement: Judgement;
  /** hitTime − eventTime in seconds (negative = early). NaN for tick misses. */
  delta: number;
}

export interface InputMatcherOptions {
  /** What a wrong chord (`chordOk === false`) does. Default 'miss'. */
  wrongChord?: 'miss' | 'downgrade';
}

/** True for events the player must strum (not 'N' / empty). */
export function isPlayable(e: ChordEvent): boolean {
  return !!e.chord && e.chord !== 'N' && Number.isFinite(e.time);
}

/** Count of playable events — use this for `new ScoreKeeper(count, difficulty)`. */
export function playableCount(events: readonly ChordEvent[]): number {
  let n = 0;
  for (const e of events) if (isPlayable(e)) n++;
  return n;
}

interface Slot {
  index: number;
  event: ChordEvent;
  done: boolean;
}

export class InputMatcher {
  private readonly slots: Slot[];
  private readonly windows: TimingWindows;
  private readonly wrongChord: 'miss' | 'downgrade';
  /** All slots before this index are resolved. */
  private cursor = 0;
  private resolved = 0;

  constructor(events: readonly ChordEvent[], windows: TimingWindows, opts: InputMatcherOptions = {}) {
    this.windows = { perfect: windows.perfect, good: windows.good };
    this.wrongChord = opts.wrongChord ?? 'miss';
    this.slots = events
      .map((event, index) => ({ index, event, done: false }))
      .filter((s) => isPlayable(s.event))
      .sort((a, b) => a.event.time - b.event.time || a.index - b.index);
  }

  /** Number of playable events. */
  get total(): number { return this.slots.length; }
  /** Number of events already judged. */
  get judgedCount(): number { return this.resolved; }
  get isDone(): boolean { return this.resolved >= this.slots.length; }

  /** Whether the event at original index `index` has been judged. */
  isJudged(index: number): boolean {
    const s = this.slots.find((x) => x.index === index);
    return s ? s.done : false;
  }

  /**
   * Register a strum at `songTime`. Returns the judged event, or `null` when no
   * un-judged event's Good window contains the hit.
   */
  hit(songTime: number, chordOk = true): MatchResult | null {
    if (!Number.isFinite(songTime)) return null;
    const good = this.windows.good;
    let best: Slot | null = null;
    let bestAbs = Infinity;
    for (let i = this.cursor; i < this.slots.length; i++) {
      const s = this.slots[i];
      const d = songTime - s.event.time;
      if (d < -good - 1e-9) break; // sorted: later events are even further away
      if (s.done) continue;
      const a = Math.abs(d);
      if (a <= good + 1e-9 && a < bestAbs) {
        best = s;
        bestAbs = a;
      }
    }
    if (!best) return null;

    const delta = songTime - best.event.time;
    let j = judge(delta, this.windows);
    if (!chordOk) {
      if (this.wrongChord === 'miss') j = 'miss';
      else j = j === 'perfect' ? 'good' : 'miss';
    }
    this.resolve(best);
    return { index: best.index, event: best.event, judgement: j, delta };
  }

  /** Mark every event whose Good window has passed as Miss. Returns the newly missed events. */
  tick(songTime: number): MatchResult[] {
    const out: MatchResult[] = [];
    const good = this.windows.good;
    for (let i = this.cursor; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (songTime <= s.event.time + good + 1e-9) break;
      if (!s.done) {
        this.resolve(s);
        out.push({ index: s.index, event: s.event, judgement: 'miss', delta: Number.NaN });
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

  private resolve(s: Slot): void {
    s.done = true;
    this.resolved++;
    while (this.cursor < this.slots.length && this.slots[this.cursor].done) this.cursor++;
  }
}
