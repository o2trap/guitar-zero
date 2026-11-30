/**
 * The ONLY place the UI touches `src/game/**` and `src/analysis/**` gameplay
 * APIs. If a signature changes, fix it here.
 */
import { chartForDifficulty } from '../../analysis/difficulty';
import { chordFamilyColor } from '../../game/chordColors';
import { chordShape } from '../../game/chordShapes';
import { SongClock } from '../../game/clock';
import { Highway3D, isWebGLAvailable } from '../../game/Highway3D';
import { InputMatcher, playableCount, type MatchResult } from '../../game/inputMatcher';
import { ScoreKeeper, type RegisterResult } from '../../game/scoring';
import type { Chart, ChordEvent, Difficulty, Judgement, ScoreSummary } from '../../types';
import type { DiagramData } from '../../ui/ChordDiagram';

export { SongClock, Highway3D, isWebGLAvailable };

/** Playable events for a difficulty, sorted by time. */
export function eventsFor(chart: Chart, d: Difficulty): ChordEvent[] {
  return chartForDifficulty(chart, d)
    .filter((e) => e.chord && e.chord !== 'N')
    .sort((a, b) => a.time - b.time);
}

export function colorFor(chord: string, colorBlind: boolean): string {
  return chordFamilyColor(chord, colorBlind);
}

export function diagramFor(chord: string): DiagramData | null {
  const s = chordShape(chord);
  if (!s) return null;
  return {
    frets: s.frets.map((f) => (f < 0 ? null : f)),
    fingers: s.fingers.map((f) => (f > 0 ? f : null)),
    baseFret: s.baseFret,
    barre: s.barre ? { fret: s.barre.fret, from: s.barre.fromString, to: s.barre.toString } : undefined,
  };
}

export interface Judged {
  index: number;
  judgement: Judgement;
  result: RegisterResult;
}

/** Scoring + input matching for one run of a chart. */
export class GameSession {
  readonly keeper: ScoreKeeper;
  private matcher: InputMatcher;

  constructor(
    private readonly events: ChordEvent[],
    difficulty: Difficulty,
  ) {
    this.keeper = new ScoreKeeper(playableCount(events), difficulty);
    this.matcher = new InputMatcher(events, this.keeper.windows);
  }

  private register(m: MatchResult): Judged {
    return { index: m.index, judgement: m.judgement, result: this.keeper.register(m.judgement) };
  }

  /** Strum at song time `t` (latency already applied). Null = ghost strum. */
  strum(t: number): Judged | null {
    const m = this.matcher.hit(t);
    return m ? this.register(m) : null;
  }

  /** Events whose window has passed unhit. */
  advance(t: number): Judged[] {
    return this.matcher.tick(t).map((m) => this.register(m));
  }

  /** Practice loop: re-arm every event at/after `t` (earlier ones stay resolved, not re-scored). */
  rearmFrom(t: number): void {
    this.matcher = new InputMatcher(this.events, this.keeper.windows);
    // tick(x) resolves events with time < x - good, i.e. everything before t.
    this.matcher.tick(t + this.keeper.windows.good - 1e-6);
  }

  /** Resolve everything left as misses (song end). */
  finish(): Judged[] {
    return this.advance(Number.POSITIVE_INFINITY);
  }

  summary(): ScoreSummary {
    return this.keeper.summary();
  }
}
