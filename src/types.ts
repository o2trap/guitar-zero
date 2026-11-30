/**
 * Shared contracts for Guitar Zero. Every module imports from here.
 * All times are in SONG TIME (seconds from the start of the original recording),
 * never wall-clock time.
 */

/** Chord label as produced by analysis: root (sharps only) + optional quality, e.g. "C", "F#m", "A#". "N" = no chord. */
export type ChordLabel = string;

export interface ChordEvent {
  /** Start, in song seconds. */
  time: number;
  /** Length, in song seconds. */
  duration: number;
  chord: ChordLabel;
  /** 0..1 detection confidence (optional). */
  strength?: number;
}

export interface BeatInfo {
  bpm: number;
  /** Beat positions in song seconds. */
  beats: number[];
  confidence: number;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export type SongSource = 'file' | 'youtube';

export interface Chart {
  /** Raw analysis output (every detected change). */
  chords: ChordEvent[];
  beat: BeatInfo;
  /** Song length in seconds. */
  duration: number;
  /** Analysis version, bump to invalidate caches. */
  version: number;
}

export interface SongRecord {
  /** SHA-256 of file bytes (file) or `yt:<videoId>` (youtube). */
  id: string;
  source: SongSource;
  title: string;
  artist?: string;
  /** data: URL or blob-free URL for album art; optional. */
  art?: string;
  chart: Chart;
  /** Original audio for file songs (kept so we can replay without re-upload). */
  audio?: Blob;
  createdAt: number;
  best: Partial<Record<Difficulty, BestScore>>;
}

export interface BestScore {
  score: number;
  accuracy: number;
  grade: Grade;
  stars: number;
  maxCombo: number;
  at: number;
}

export type Judgement = 'perfect' | 'good' | 'miss';
export type Grade = 'S' | 'A' | 'B' | 'C';

export interface TimingWindows {
  /** Half-width in seconds of the Perfect window. */
  perfect: number;
  /** Half-width in seconds of the Good window. */
  good: number;
}

export interface ScoreSummary {
  score: number;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  total: number;
  /** 0..1 */
  accuracy: number;
  grade: Grade;
  stars: number;
}

export interface Settings {
  reducedMotion: boolean;
  colorBlind: boolean;
  /** 0..1 */
  effectsVolume: number;
  /** 0..1 */
  musicVolume: number;
  /** Milliseconds added to input timestamps (positive = player is late). */
  latencyOffsetMs: number;
  difficulty: Difficulty;
  highwayTheme: string;
}

export const DEFAULT_SETTINGS: Settings = {
  reducedMotion: false,
  colorBlind: false,
  effectsVolume: 0.7,
  musicVolume: 0.9,
  latencyOffsetMs: 0,
  difficulty: 'medium',
  highwayTheme: 'neon',
};

/** Progress messages from the analysis worker. */
export type AnalysisProgress = { stage: 'decode' | 'beats' | 'chroma' | 'chords' | 'done'; progress: number };
