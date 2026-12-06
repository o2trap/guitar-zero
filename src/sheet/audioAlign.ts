/**
 * "Use these chords": line a parsed chord sheet up with a song.
 *
 *  - File songs with stored audio: decode the audio, run the analysis with per-frame chord scores
 *    (`analyzeAudioRaw(…, { includeScores: true })`, in the worker, with progress) and align the sheet
 *    to them with the HMM aligner (hmmAlign.ts). The scores are cached per song for the session
 *    (memory only; ~100 KB per 4-minute song), so re-aligning after changing capo / transpose or
 *    accepting a suggested transposition is instant.
 *  - YouTube songs (no audio stored) and songs saved chart-only: `naiveAlign` (the sheet's chords
 *    spread over the automatic chord changes) with a note that a rescan gives exact timing.
 */
import { analyzeAudioRaw, isAnalysisSupported, type AnalysisInput, type AnalyzeAudioRawOptions, type ChordScores, type RawAnalysis } from '../analysis/client';
import { decodeFile } from '../audio/decode';
import { beatGrid, beatLength } from '../chart/track';
import type { AnalysisProgress, ChordEvent, SongRecord } from '../types';
import { naiveAlignChords } from './align';
import { hmmAlignScores, hmmAlignTransposed, type HmmAlignOptions, type SheetAlignment } from './hmmAlign';
import type { ParsedSheet } from './parseSheet';

/** Why the audio couldn't be used (the chords are then spread evenly with `naiveAlign`). */
export type FallbackReason = 'youtube' | 'no-audio' | 'unsupported' | 'failed';

export interface AlignOutcome {
  /** Timed chords, song time, contiguous over [0, duration]. */
  chords: ChordEvent[];
  /** 'audio' = lined up with the recording; 'estimate' = spread over the automatic chord changes. */
  method: 'audio' | 'estimate';
  /** The audio alignment details (method 'audio'). */
  alignment?: SheetAlignment;
  /** Set when method is 'estimate'. */
  reason?: FallbackReason;
  /** Error text when reason is 'failed'. */
  error?: string;
}

export interface SongAlignOptions {
  onProgress?: (p: AnalysisProgress) => void;
  signal?: AbortSignal;
  /** Semitones added to the sheet's chords (accepting a suggested transposition). */
  transpose?: number;
}

export interface SongAligner {
  /** Whether `align` will use the recording (and why not). */
  availability(song: SongRecord): { audio: true } | { audio: false; reason: FallbackReason };
  /** True when the song's chord scores are already cached (aligning is then instant). */
  isReady(song: SongRecord): boolean;
  align(sheet: ParsedSheet, song: SongRecord, opts?: SongAlignOptions): Promise<AlignOutcome>;
}

export interface SongAlignerDeps {
  decode: (blob: Blob) => Promise<AnalysisInput>;
  analyze: (input: AnalysisInput, onProgress: ((p: AnalysisProgress) => void) | undefined, options: AnalyzeAudioRawOptions) => Promise<RawAnalysis>;
  supported: () => boolean;
  /** Songs whose scores stay cached (most recent first). Default 6. */
  cacheSize?: number;
}

/** Fallback text for the UI. */
export const FALLBACK_TEXT: Record<FallbackReason, string> = {
  youtube: 'YouTube songs have no stored audio, so the chords are spread over the automatic chord changes. For exact timing, use Rescan.',
  'no-audio': "This song's audio isn't stored, so the chords are spread over the automatic chord changes. For exact timing, use Rescan.",
  unsupported: "This browser can't analyse audio here, so the chords are spread over the automatic chord changes.",
  failed: "Couldn't listen to the song, so the chords are spread over the automatic chord changes.",
};

function isAbort(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}

export function createSongAligner(deps: SongAlignerDeps): SongAligner {
  const cache = new Map<string, ChordScores>();
  const limit = Math.max(1, deps.cacheSize ?? 6);
  const keyOf = (song: SongRecord) => `${song.id}:${song.audio?.size ?? 0}`;
  const remember = (key: string, scores: ChordScores) => {
    cache.delete(key);
    cache.set(key, scores);
    while (cache.size > limit) cache.delete(cache.keys().next().value as string);
  };

  const availability: SongAligner['availability'] = (song) => {
    if (song.source === 'youtube') return { audio: false, reason: 'youtube' };
    if (!song.audio) return { audio: false, reason: 'no-audio' };
    if (!cache.has(keyOf(song)) && !deps.supported()) return { audio: false, reason: 'unsupported' };
    return { audio: true };
  };

  const estimate = (sheet: ParsedSheet, song: SongRecord, reason: FallbackReason, error?: string): AlignOutcome => ({
    chords: naiveAlignChords(sheet.sequence, song.chart),
    method: 'estimate',
    reason,
    ...(error ? { error } : {}),
  });

  return {
    availability,
    isReady: (song) => cache.has(keyOf(song)),
    async align(sheet, song, opts = {}) {
      const avail = availability(song);
      if (!avail.audio) return estimate(sheet, song, avail.reason);
      const key = keyOf(song);
      let scores = cache.get(key);
      if (!scores) {
        try {
          const input = await deps.decode(song.audio!);
          if (opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const raw = await deps.analyze(input, opts.onProgress, { includeScores: true, signal: opts.signal });
          if (!raw.scores || raw.scores.frames.length === 0) return estimate(sheet, song, 'failed', 'The analysis returned no chord scores.');
          scores = raw.scores;
          remember(key, scores);
        } catch (err) {
          if (isAbort(err)) throw err;
          return estimate(sheet, song, 'failed', err instanceof Error ? err.message : String(err));
        }
      } else remember(key, scores);
      const duration = song.chart.duration > 0 ? song.chart.duration : undefined;
      const beats = beatGrid(song.chart.beat, song.chart.duration);
      const timeScale = scores.timeScale > 0 ? scores.timeScale : 1;
      const options: HmmAlignOptions = {
        beats,
        duration,
        beatSeconds: beats.length >= 2 ? beatLength(beats) : undefined,
        // Frames are in seconds of the analysed audio; song time = audio time * timeScale (1 for files).
        ...(timeScale !== 1 ? { toSongTime: (t: number) => t * timeScale } : {}),
      };
      const alignment = opts.transpose ? hmmAlignTransposed(sheet, scores, opts.transpose, options) : hmmAlignScores(sheet, scores, options);
      return { chords: alignment.chords, method: 'audio', alignment };
    },
  };
}

let shared: SongAligner | null = null;
let supported: boolean | null = null;

/** The app's aligner (browser: Web Audio decoding + the analysis worker). Created on first use. */
export function defaultSongAligner(): SongAligner {
  if (!shared) {
    shared = createSongAligner({
      decode: decodeFile,
      analyze: analyzeAudioRaw,
      supported: () => (supported ??= isAnalysisSupported()),
    });
  }
  return shared;
}

/** One line for the editor after the chords were used. */
export function describeOutcome(outcome: AlignOutcome): string {
  const a = outcome.alignment;
  if (outcome.method === 'estimate' || !a) return FALLBACK_TEXT[outcome.reason ?? 'failed'];
  const fit = `${Math.round(a.confidence * 100)}%`;
  if (!a.matches) return `Lined up with the recording, but the sheet doesn't fit it well (${fit}): check the chords.`;
  const order = a.mode === 'sections' ? ', sections matched in the order the song plays them' : '';
  return `Lined up with the recording (fit ${fit}${order}). Check the timing, then save.`;
}
