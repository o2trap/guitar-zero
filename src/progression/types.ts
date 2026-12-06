/** Stage 5 progression contracts (stored under the 'progress' key of the settings store). */
import type { Difficulty, InputMode, ScoreSummary } from '../types';

export const PROGRESS_VERSION = 2;

export interface PlayerStats {
  /** Finished runs (practice and tutorial included). */
  songsPlayed: number;
  /** Strums hit (Perfect + Good). */
  totalStrums: number;
  perfects: number;
  cleanChanges: number;
  bestCombo: number;
  sGrades: number;
  /** Seconds of actual playing (pauses excluded). */
  timePlayedSec: number;
  zeroActivations: number;
  practiceRuns: number;
  micRuns: number;
}

export interface SongProgress {
  title: string;
  plays: number;
  /** Levels cleared (not practice, accuracy ≥ 50 %). */
  cleared: Difficulty[];
  lastPlayed: number;
}

export interface Streak {
  /** Days in a row with at least one finished run. */
  current: number;
  best: number;
  /** Local day key (YYYY-MM-DD) of the last run. */
  lastDay: string | null;
}

/** One-off app events counted for achievements. */
export type ProgressEventType = 'tutorial-complete' | 'calibrated' | 'editor-saved' | 'sheet-pasted' | 'youtube-added' | 'song-added';

export const PROGRESS_EVENT_TYPES: readonly ProgressEventType[] = ['tutorial-complete', 'calibrated', 'editor-saved', 'sheet-pasted', 'youtube-added', 'song-added'];

export interface ProgressEvent {
  type: ProgressEventType;
}

export interface PlayerProgress {
  version: typeof PROGRESS_VERSION;
  /** Kept from stage 3 (same meaning). */
  tutorialComplete: boolean;
  /** Achievement ids in the order earned (stage 3 shape, kept for compatibility). */
  achievements: string[];
  /** Achievement id → when it was earned (ms since epoch). */
  unlockedAt: Record<string, number>;
  xp: number;
  /** Derived from `xp` (stored for convenience; recomputed on every load). */
  level: number;
  stats: PlayerStats;
  songs: Record<string, SongProgress>;
  streak: Streak;
  /** Local day key of the last daily first-play bonus. */
  dailyBonusDay: string | null;
  /** Counts of one-off events (editor saves, YouTube adds…). */
  events: Partial<Record<ProgressEventType, number>>;
  createdAt: number;
  updatedAt: number;
}

/** Everything progression needs to know about one finished run. */
export interface RunRecord {
  songId: string;
  songTitle: string;
  difficulty: Difficulty;
  summary: ScoreSummary;
  /** Slower speed or a loop was used (or the tutorial song). */
  practice: boolean;
  input: InputMode;
  /** Slowest practice speed used during the run (1 = never slowed down). */
  minSpeed: number;
  /** Seconds actually played (pauses excluded). */
  playedSec: number;
  /** The tutorial's generated practice song. */
  tutorial?: boolean;
  /** The song's best scores BEFORE this run (earlier clears count, so no first-clear bonus). */
  priorBest?: Partial<Record<Difficulty, { accuracy: number }>>;
  /** When the run finished (ms since epoch). */
  at: number;
}
