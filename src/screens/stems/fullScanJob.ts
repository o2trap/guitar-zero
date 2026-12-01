/**
 * Full scan (stage 4): make a guitar-less backing track for a song.
 *
 * File songs (`runFileFullScan`): decode the stored audio → separateStems → makeBacking →
 * encodeBacking → putBacking (song.stems = ready). Runs after the chord analysis (the chart is
 * mix-based and left alone).
 *
 * YouTube songs (`runYouTubeFullScan`): capture the tab at 1x for the whole song through the
 * quick-scan machinery (gate + time map, `targetRate: 1`), which also yields the chords and beats
 * from the captured audio; then the captured audio is laid out on the song timeline (gaps from
 * ads / missed bits = silence, see songTimeline.ts), separated, and only the BACKING is kept —
 * never the captured original.
 *
 * Both are cancellable (AbortSignal) and report progress with an ETA. A failure never touches
 * the song's chart, audio or scores; `song.stems` becomes 'failed' (a cancel leaves it as it was).
 */
import { resample } from '../../analysis/resample';
import type { BackingMeta, Chart, SongRecord } from '../../types';
import type { CapturedAudio } from '../../youtube/timeMap';
import type { ScanProgress } from '../youtube/ytBridge';
import { renderSongTimeline } from './songTimeline';
import type { StemInput, StemsApi, StemSupport } from './stemsApi';

export const STEMS_RATE = 44100;
export const STEMS_ENGINE = 'htdemucs_6s';

export type FullScanPhase = 'model' | 'capturing' | 'analysing' | 'decoding' | 'separating' | 'encoding' | 'saving' | 'done';

export interface FullScanProgress {
  phase: FullScanPhase;
  /** 0..1 over the whole job. */
  overall: number;
  /** Model download bytes (phase 'model'). */
  loaded?: number;
  total?: number;
  /** Separation chunks (phase 'separating'). */
  done?: number;
  chunks?: number;
  /** Seconds left in the current phase, when known. */
  etaSec?: number;
  /** YouTube capture progress (phases 'capturing' / 'analysing'). */
  scan?: ScanProgress;
}

export class StemsUnsupportedError extends Error {
  constructor(reason?: string) {
    super(reason || "This device can't run the stem separator.");
    this.name = 'StemsUnsupportedError';
  }
}

/** Minimal AudioBuffer surface (tests pass plain objects). */
export interface PcmBuffer {
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly length: number;
  getChannelData(c: number): Float32Array;
}

export interface FullScanStorage {
  putBacking(songId: string, blob: Blob, meta: Partial<BackingMeta>): Promise<SongRecord>;
  markStemsFailed(songId: string, error: string): Promise<void>;
}

function isAbort(err: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (err as { name?: string } | null)?.name === 'AbortError';
}

function abortError(): Error {
  return typeof DOMException === 'function' ? new DOMException('Full scan cancelled', 'AbortError') : Object.assign(new Error('Full scan cancelled'), { name: 'AbortError' });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function message(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err);
}

/** Stereo 44.1 kHz input for the separator (mono is duplicated). */
export function toStemInput(buf: PcmBuffer): StemInput {
  const l0 = buf.getChannelData(0);
  const r0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l0;
  const left = resample(l0, buf.sampleRate, STEMS_RATE);
  const right = r0 === l0 ? left : resample(r0, buf.sampleRate, STEMS_RATE);
  return { left, right, sampleRate: STEMS_RATE };
}

/** Phase spans of the overall bar. */
const FILE_SPANS: Record<'model' | 'decoding' | 'separating' | 'encoding' | 'saving', [number, number]> = {
  model: [0, 0.12],
  decoding: [0.12, 0.17],
  separating: [0.17, 0.93],
  encoding: [0.93, 0.98],
  saving: [0.98, 1],
};
const YT_SPANS: Record<'model' | 'capturing' | 'analysing' | 'separating' | 'encoding' | 'saving', [number, number]> = {
  model: [0, 0.02],
  capturing: [0.02, 0.45],
  analysing: [0.45, 0.52],
  separating: [0.52, 0.94],
  encoding: [0.94, 0.98],
  saving: [0.98, 1],
};

const at = (span: [number, number], f: number) => span[0] + (span[1] - span[0]) * Math.min(1, Math.max(0, Number.isFinite(f) ? f : 0));

function safe(onProgress: (p: FullScanProgress) => void): (p: FullScanProgress) => void {
  return (p) => {
    try {
      onProgress(p);
    } catch {
      /* a throwing listener must not kill the job */
    }
  };
}

/** Rough ETA for separating `seconds` of audio on this device. */
export function separationEta(seconds: number, support: Pick<StemSupport, 'estSecondsPerMinute'> | null): number | undefined {
  const per = support?.estSecondsPerMinute;
  return per && per > 0 ? (seconds / 60) * per : undefined;
}

async function checkSupport(api: StemsApi): Promise<StemSupport> {
  const support = await api.getStemSupport();
  if (!support.ok) throw new StemsUnsupportedError(support.reason);
  return support;
}

async function separateToBacking(
  api: StemsApi,
  input: StemInput,
  support: StemSupport,
  span: { sep: [number, number]; enc: [number, number] },
  emit: (p: FullScanProgress) => void,
  signal?: AbortSignal,
): Promise<{ blob: Blob; sampleRate: number }> {
  const seconds = input.left.length / input.sampleRate;
  emit({ phase: 'separating', overall: at(span.sep, 0), done: 0, chunks: 0, etaSec: separationEta(seconds, support) });
  // The six stems stay inside this closure, so they can be freed before encoding.
  const onSep = (p: { done: number; total: number; etaSec: number }) =>
    emit({ phase: 'separating', overall: at(span.sep, p.total > 0 ? p.done / p.total : 0), done: p.done, chunks: p.total, etaSec: p.etaSec });
  const backing = await (async () => {
    // Prefer the core's backing-only separation (a third of the memory); fall back to all six stems.
    if (api.separateBacking) {
      const r = await api.separateBacking(input, onSep, signal);
      throwIfAborted(signal);
      return r.backing;
    }
    const stems = await api.separateStems(input, onSep, signal);
    throwIfAborted(signal);
    return api.makeBacking(stems);
  })();
  emit({ phase: 'encoding', overall: at(span.enc, 0) });
  const blob = await api.encodeBacking(backing);
  throwIfAborted(signal);
  emit({ phase: 'encoding', overall: at(span.enc, 1) });
  return { blob, sampleRate: backing.sampleRate };
}

export interface FileFullScanDeps extends FullScanStorage {
  api: StemsApi;
  decode(blob: Blob): Promise<PcmBuffer>;
  now?: () => number;
}

/**
 * File song → backing track. Resolves with the updated song record (stems: ready).
 * Rejects with AbortError on cancel (song untouched), StemsUnsupportedError on a weak device, or
 * the underlying error (song.stems = failed; chart/audio/scores untouched).
 */
export async function runFileFullScan(
  song: Pick<SongRecord, 'id' | 'audio' | 'chart'>,
  onProgress: (p: FullScanProgress) => void,
  signal: AbortSignal | undefined,
  deps: FileFullScanDeps,
): Promise<SongRecord> {
  const emit = safe(onProgress);
  const { api } = deps;
  try {
    throwIfAborted(signal);
    if (!song.audio) throw new Error("This song's audio isn't stored on this device. Re-pick the file first.");
    const support = await checkSupport(api);
    emit({ phase: 'model', overall: at(FILE_SPANS.model, 0) });
    await api.ensureModel((p) => emit({ phase: 'model', overall: at(FILE_SPANS.model, p.total > 0 ? p.loaded / p.total : 0), loaded: p.loaded, total: p.total }), signal);
    throwIfAborted(signal);
    emit({ phase: 'decoding', overall: at(FILE_SPANS.decoding, 0) });
    const buf = await deps.decode(song.audio);
    throwIfAborted(signal);
    const input = toStemInput(buf);
    emit({ phase: 'decoding', overall: at(FILE_SPANS.decoding, 1) });
    const { blob, sampleRate } = await separateToBacking(api, input, support, { sep: FILE_SPANS.separating, enc: FILE_SPANS.encoding }, emit, signal);
    emit({ phase: 'saving', overall: at(FILE_SPANS.saving, 0) });
    const rec = await deps.putBacking(song.id, blob, {
      createdAt: (deps.now ?? Date.now)(),
      engine: `${STEMS_ENGINE}/${support.backend ?? 'unknown'}`,
      sampleRate,
      duration: input.left.length / input.sampleRate,
    });
    emit({ phase: 'done', overall: 1 });
    return rec;
  } catch (err) {
    if (isAbort(err, signal)) throw err instanceof Error && err.name === 'AbortError' ? err : abortError();
    if (!(err instanceof StemsUnsupportedError)) await deps.markStemsFailed(song.id, message(err));
    throw err;
  }
}

// ---------------------------------------------------------------------------
// YouTube

/** The quick-scan entry point (ytBridge `runQuickScan`) with the options the full scan needs. */
export type ScanFn = (
  onProgress: (p: ScanProgress) => void,
  signal: AbortSignal | undefined,
  options: { targetRate: number; onCaptured: (c: CapturedAudio) => void },
) => Promise<Chart>;

export interface YouTubeFullScanResult {
  chart: Chart;
  backing: Blob;
  meta: Omit<BackingMeta, 'bytes' | 'mime'>;
  /** 0..1 of the song that was captured (the rest of the backing is silence). */
  coverage: number;
}

export interface YouTubeFullScanDeps {
  api: StemsApi;
  scan: ScanFn;
  now?: () => number;
}

/**
 * Capture at 1x, analyse, separate. Saving is the caller's (chart via saveYouTubeScan, then the
 * backing via putBacking) so a rescan merges with the stored song like a quick scan does.
 */
export async function runYouTubeFullScan(onProgress: (p: FullScanProgress) => void, signal: AbortSignal | undefined, deps: YouTubeFullScanDeps): Promise<YouTubeFullScanResult> {
  const emit = safe(onProgress);
  const { api } = deps;
  throwIfAborted(signal);
  const support = await checkSupport(api);
  // Normally already downloaded by the notice step (before the share prompt); cached = instant.
  emit({ phase: 'model', overall: at(YT_SPANS.model, 0) });
  await api.ensureModel((p) => emit({ phase: 'model', overall: at(YT_SPANS.model, p.total > 0 ? p.loaded / p.total : 0), loaded: p.loaded, total: p.total }), signal);
  throwIfAborted(signal);

  let captured: CapturedAudio | null = null;
  const chart = await deps.scan(
    (p) => {
      if (p.phase === 'analysing' || p.phase === 'done') emit({ phase: 'analysing', overall: at(YT_SPANS.analysing, p.analysis ?? 0), scan: p });
      else {
        const f = p.duration > 0 ? p.songTime / p.duration : 0;
        emit({ phase: 'capturing', overall: at(YT_SPANS.capturing, f), scan: p, etaSec: p.duration > 0 ? Math.max(0, p.duration - p.songTime) : undefined });
      }
    },
    signal,
    { targetRate: 1, onCaptured: (c) => (captured = c) },
  );
  throwIfAborted(signal);
  const cap = captured as CapturedAudio | null;
  if (!cap) throw new Error('No audio was captured.');
  const duration = chart.duration;
  const mono = renderSongTimeline(cap, duration, { outRate: STEMS_RATE });
  captured = null;
  const input: StemInput = { left: mono, right: mono, sampleRate: STEMS_RATE };
  const { blob, sampleRate } = await separateToBacking(api, input, support, { sep: YT_SPANS.separating, enc: YT_SPANS.encoding }, emit, signal);
  emit({ phase: 'saving', overall: at(YT_SPANS.saving, 0) });
  let covered = 0;
  for (const s of cap.map.segments) covered += s.rate * s.duration;
  return {
    chart,
    backing: blob,
    meta: { createdAt: (deps.now ?? Date.now)(), engine: `${STEMS_ENGINE}/${support.backend ?? 'unknown'}`, sampleRate, duration },
    coverage: duration > 0 ? Math.min(1, covered / duration) : 0,
  };
}
