/** Shared helpers for the mic tests (Node). Not used by the app. */
import { MicAnalyzer, buildStrum, type MicAnalyzerOptions, type Strum, type StrumFeatures } from './analyzer';
import type { ChordMatchOptions } from './chordMatch';
import type { Onset } from './onset';
import type { ChordLabel } from '../types';

export interface PipelineResult {
  onsets: Onset[];
  features: StrumFeatures[];
  strums: Strum[];
  analyzer: MicAnalyzer;
}

/**
 * Feed `audio` through MicAnalyzer exactly like the worklet → Worker path does (fixed-size blocks
 * tagged with their AudioContext frame index) and build Strums like micInput does.
 */
export function runPipeline(
  audio: Float32Array,
  sampleRate: number,
  opts: {
    blockSize?: number;
    startFrame?: number;
    expected?: (ctxTime: number) => ChordLabel | null;
    match?: Partial<ChordMatchOptions>;
    analyzer?: Omit<MicAnalyzerOptions, 'sampleRate'>;
  } = {},
): PipelineResult {
  const analyzer = new MicAnalyzer({ ...opts.analyzer, sampleRate });
  const block = opts.blockSize ?? 512;
  const start = opts.startFrame ?? 0;
  const onsets: Onset[] = [];
  const features: StrumFeatures[] = [];
  const strums: Strum[] = [];
  for (let i = 0; i < audio.length; i += block) {
    // Copy: the real worklet transfers fresh buffers.
    const chunk = audio.slice(i, Math.min(audio.length, i + block));
    for (const e of analyzer.process(chunk, start + i)) {
      if (e.type === 'onset') onsets.push(e.onset);
      else {
        features.push(e.features);
        strums.push(buildStrum(e.features, opts.expected ? opts.expected(e.features.ctxTime) : null, opts.match));
      }
    }
  }
  // Flush trailing strums with a little silence.
  const tail = new Float32Array(Math.round(sampleRate * 0.5));
  for (const e of analyzer.process(tail, start + audio.length)) {
    if (e.type === 'onset') onsets.push(e.onset);
    else {
      features.push(e.features);
      strums.push(buildStrum(e.features, opts.expected ? opts.expected(e.features.ctxTime) : null, opts.match));
    }
  }
  return { onsets, features, strums, analyzer };
}

/** For each expected time, the nearest detected time (or undefined) and its error in ms. */
export function nearestErrors(truth: number[], detected: number[]): { t: number; err: number | undefined }[] {
  return truth.map((t) => {
    let best: number | undefined;
    for (const d of detected) if (best === undefined || Math.abs(d - t) < Math.abs(best - t)) best = d;
    return { t, err: best === undefined ? undefined : (best - t) * 1000 };
  });
}
