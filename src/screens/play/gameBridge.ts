/**
 * The ONLY place the UI touches `src/game/**` and `src/analysis/**` gameplay
 * APIs. If a signature changes, fix it here.
 */
import { chordFamilyColor } from '../../game/chordColors';
import { chordShape } from '../../game/chordShapes';
import { SongClock } from '../../game/clock';
import { Highway3D, isWebGLAvailable } from '../../game/Highway3D';
import { InputMatcher, type MatchResult } from '../../game/inputMatcher';
import { ScoreKeeper, windowsFor, type ChangeCallout, type ChangeJudgement, type RegisterResult, type StrumCallout } from '../../game/scoring';
import type { Chart, ChordEvent, Difficulty, Judgement, LevelChart, ScoreSummary, StrumNote, TimingWindows } from '../../types';
import type { DiagramData } from '../../ui/ChordDiagram';

export type { ChangeCallout, StrumCallout };

export { SongClock, Highway3D, isWebGLAvailable };

/** The pre-built level for a difficulty, with chords sorted and 'N' removed. */
export function levelFor(chart: Chart, d: Difficulty): LevelChart {
  const level = chart.levels[d];
  return {
    ...level,
    chords: level.chords.filter((e: ChordEvent) => e.chord && e.chord !== 'N').sort((a, b) => a.time - b.time),
    strums: [...level.strums].sort((a, b) => a.time - b.time),
  };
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
  /** Index into `level.strums` (as given to the highway). */
  index: number;
  judgement: Judgement;
  change: ChangeJudgement | null;
  result: RegisterResult;
}

/**
 * Scoring + input matching for one run of a level. The scored targets are the
 * level's strums; chord changes are scored by the ScoreKeeper's change track.
 */
export class GameSession {
  readonly keeper: ScoreKeeper;
  private matcher: InputMatcher;
  private readonly strums: StrumNote[];
  private readonly windows: TimingWindows;

  /** Good window half-width (s) for this level (the mic uses it to pick the expected chord). */
  get goodWindow(): number {
    return this.windows.good;
  }

  constructor(level: LevelChart) {
    this.strums = level.strums;
    this.windows = windowsFor(level.difficulty);
    this.keeper = new ScoreKeeper(this.strums, level.difficulty);
    this.matcher = new InputMatcher(this.strums, this.windows);
  }

  private register(m: MatchResult): Judged {
    return { index: m.index, judgement: m.judgement, change: m.change, result: this.keeper.register(m) };
  }

  /**
   * Strum at song time `t` (latency already applied). Null = ghost strum.
   * `chordOk`: from the mic's chord check (true/false); undefined in tap mode (timing only).
   */
  strum(t: number, chordOk?: boolean): Judged | null {
    const m = this.matcher.hit(t, chordOk);
    return m ? this.register(m) : null;
  }

  /** Targets whose window has passed unhit. */
  advance(t: number): Judged[] {
    return this.matcher.tick(t).map((m) => this.register(m));
  }

  /** Practice loop: re-arm every target at/after `t` (earlier ones stay resolved, not re-scored). */
  rearmFrom(t: number): void {
    this.matcher = new InputMatcher(this.strums, this.windows);
    // tick(x) resolves targets with time < x - good, i.e. everything before t; discard those.
    this.matcher.tick(t + this.windows.good - 1e-6);
  }

  /** Resolve everything left as misses (song end). */
  finish(): Judged[] {
    return this.advance(Number.POSITIVE_INFINITY);
  }

  summary(): ScoreSummary {
    return this.keeper.summary();
  }
}
