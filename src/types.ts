/**
 * Shared contracts for Guitar Zero. Every module imports from here.
 * All times are in SONG TIME (seconds from the start of the original recording),
 * never wall-clock time.
 */

/**
 * Chord label as produced by analysis: root (sharps only) + quality suffix "" | "m" | "7" | "maj7" | "m7",
 * e.g. "C", "F#m", "A#7", "Cmaj7", "Dm7" (7th labels since ANALYSIS_VERSION 2). "N" = no chord.
 */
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

/**
 * Per-song levels. Every analysed song gets all three.
 * - beginner: main chords only (simplified to major/minor triads), few changes, one strum per chord change, wide timing.
 * - advanced: most chord changes, strum on beats 1 and 3 (half notes), medium timing.
 * - pro: every detected change, strum on every beat (8th notes when tempo < ~100 bpm), tight timing.
 */
export type Difficulty = 'beginner' | 'advanced' | 'pro';

export const DIFFICULTIES: readonly Difficulty[] = ['beginner', 'advanced', 'pro'] as const;

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  beginner: 'Beginner',
  advanced: 'Advanced',
  pro: 'Pro',
};

/** A single strum the player must hit, in song time. */
export interface StrumNote {
  time: number;
  /** Chord that should be sounding when strumming. */
  chord: ChordLabel;
  /** True for the first strum of a new chord (shown bigger on the highway). */
  isChange: boolean;
}

/** Playable chart for one level: chords drive the cards/diagrams, strums are the scored targets. */
export interface LevelChart {
  difficulty: Difficulty;
  chords: ChordEvent[];
  strums: StrumNote[];
}

export type SongSource = 'file' | 'youtube';

export interface Chart {
  /** Raw analysis output (every detected change). */
  chords: ChordEvent[];
  beat: BeatInfo;
  /** Song length in seconds. */
  duration: number;
  /** All three levels, generated once at analysis time and stored with the song. */
  levels: Record<Difficulty, LevelChart>;
  /** Analysis version, bump to invalidate caches. */
  version: number;
  /**
   * Chord editor (all optional, additive): true once the player saved hand-fixed or
   * sheet-derived chords. A re-analysis (e.g. an `ANALYSIS_VERSION` bump) must then only
   * refresh `autoChords` and never overwrite `chords` — see `applyReanalysis` in storage/migrate.ts.
   */
  edited?: boolean;
  /** Where `chords` came from: automatic analysis, the chord editor, or a pasted chord sheet. Missing = 'auto'. */
  source?: ChartSource;
  /** The automatic analysis output, kept once chords are edited so "Reset to automatic" works. */
  autoChords?: ChordEvent[];
  /** When the edited chords were saved (ms since epoch). */
  editedAt?: number;
}

/** Origin of a chart's base chord track. */
export type ChartSource = 'auto' | 'user' | 'sheet';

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
  /**
   * Stage 4 (optional, additive): the guitar-less backing track made by a full scan. The audio
   * itself lives in the separate `stems` store (`src/storage/stems.ts`), keyed by the song id.
   * Missing = 'none'.
   */
  stems?: SongStems;
}

/** Stage 4: state of a song's separated backing track. */
export interface SongStems {
  status: 'none' | 'ready' | 'failed';
  /** Key of the backing in the `stems` store (the song id). */
  backingKey?: string;
  /** When the backing was made (ms since epoch). */
  createdAt?: number;
  /** Separation engine, e.g. "htdemucs_6s/webgpu". */
  engine?: string;
  /** Last failure, when status is 'failed'. */
  error?: string;
}

/** Stage 4: what is stored next to a backing Blob. */
export interface BackingMeta {
  createdAt: number;
  engine: string;
  sampleRate: number;
  /** Song seconds covered (= chart duration). */
  duration: number;
  /** Blob size in bytes. */
  bytes: number;
  /** Blob MIME type (e.g. audio/webm;codecs=opus, audio/wav). */
  mime: string;
}

/** Which audio plays in a run when a song has a backing track. */
export type PlayTrack = 'backing' | 'original';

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

export interface ChangeSummary {
  /** Chord changes hit on time with the right chord (or on time when chords aren't checked). */
  clean: number;
  missed: number;
  total: number;
  /** 0..1 */
  accuracy: number;
  /** False when no chord detection was available (tap mode) — changes were judged on timing only. */
  chordChecked: boolean;
}

export interface ScoreSummary {
  score: number;
  maxCombo: number;
  /** Strum timing tallies. */
  perfect: number;
  good: number;
  miss: number;
  /** Number of strum targets. */
  total: number;
  /** 0..1 strum timing accuracy: (perfect + 0.5*good) / total. */
  strumAccuracy: number;
  /** Chord-change track. */
  changes: ChangeSummary;
  /** 0..1 overall = 0.6*strumAccuracy + 0.4*changes.accuracy. Grade and stars come from this. */
  accuracy: number;
  grade: Grade;
  stars: number;
  /** Stage 5 (optional, additive): times Zero Mode was triggered this run. */
  zeroActivations?: number;
  /** Stage 5: extra points Zero Mode's doubling earned this run. */
  zeroBonus?: number;
  /** Stage 5: longest run of clean chord changes in a row. */
  maxCleanStreak?: number;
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
  /** Stage 3: how strums are detected. 'tap' = keys/touch/gamepad (timing only); 'mic' = guitar via microphone (timing + chord). */
  inputMode: InputMode;
  /** Preferred microphone (`MediaDeviceInfo.deviceId`); undefined = browser default. */
  micDeviceId?: string;
  /** 0..1 — higher picks up quieter strums (lower level gate). */
  micSensitivity: number;
  /**
   * The player confirmed they're wearing headphones THIS app session (mic mode needs them:
   * speaker bleed ruins detection). Never trusted from storage: always false after a reload.
   */
  headphonesConfirmed: boolean;
  /** `latencyOffsetMs` was measured by the calibration step (for the current input mode). */
  calibrated: boolean;
}

export type InputMode = 'tap' | 'mic';

export const DEFAULT_SETTINGS: Settings = {
  reducedMotion: false,
  colorBlind: false,
  effectsVolume: 0.7,
  musicVolume: 0.9,
  latencyOffsetMs: 0,
  difficulty: 'beginner',
  highwayTheme: 'neon',
  inputMode: 'tap',
  micSensitivity: 0.6,
  headphonesConfirmed: false,
  calibrated: false,
};

/** Progress messages from the analysis worker. */
export type AnalysisProgress = { stage: 'decode' | 'beats' | 'chroma' | 'chords' | 'done'; progress: number };
