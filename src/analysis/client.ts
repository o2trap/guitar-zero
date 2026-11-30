/**
 * Main-thread entry point for audio analysis. Runs essentia.js in a module Web Worker so the UI
 * stays responsive; one worker per call, terminated when done.
 */
import type { AnalysisProgress, Chart } from '../types';
import type { RawAnalysis } from './essentiaAnalyzer';
import type { AnalysisResponse, AnalyzeRequest } from './messages';

export type { ChordScores, Key, RawAnalysis } from './essentiaAnalyzer';

export type AnalysisInput = AudioBuffer | { samples: Float32Array; sampleRate: number };

export interface AnalyzeAudioOptions {
  /** Abort the analysis (terminates the worker; the promise rejects with an AbortError). */
  signal?: AbortSignal;
}

/** True if this browser can run the analysis worker (module workers + WebAssembly). */
export function isAnalysisSupported(): boolean {
  if (typeof Worker === 'undefined' || typeof WebAssembly !== 'object') return false;
  if (typeof WebAssembly.Module !== 'function' || typeof WebAssembly.Instance !== 'function') return false;
  // Feature-detect module workers: the browser reads `type` from the options bag only if supported.
  let supportsModule = false;
  try {
    const probe = {
      get type(): WorkerType {
        supportsModule = true;
        return 'module';
      },
    };
    // A blob URL avoids a network request; the worker is terminated immediately.
    const url = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));
    try {
      new Worker(url, probe).terminate();
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return false;
  }
  return supportsModule;
}

/** Downmix to mono (always returns a fresh array that is safe to transfer). */
export function toMono(input: AnalysisInput): { samples: Float32Array; sampleRate: number } {
  if ('samples' in input) return { samples: input.samples.slice(), sampleRate: input.sampleRate };
  const n = input.numberOfChannels;
  const len = input.length;
  if (n <= 1) return { samples: input.getChannelData(0).slice(), sampleRate: input.sampleRate };
  const out = new Float32Array(len);
  for (let c = 0; c < n; c++) {
    const ch = input.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += ch[i];
  }
  const g = 1 / n;
  for (let i = 0; i < len; i++) out[i] *= g;
  return { samples: out, sampleRate: input.sampleRate };
}

/**
 * Analyse audio and resolve with a `Chart`. `onProgress` gets overall progress (0..1).
 * The caller's buffers are copied, never detached.
 */
export function analyzeAudio(
  input: AnalysisInput,
  onProgress?: (p: AnalysisProgress) => void,
  options: AnalyzeAudioOptions = {},
): Promise<Chart> {
  return runWorker(input, undefined, onProgress, options.signal, (msg) =>
    msg.type === 'result' ? { value: msg.chart } : null,
  );
}

export interface AnalyzeAudioRawOptions extends AnalyzeAudioOptions {
  /**
   * Song seconds per audio second (2 = audio captured at 2x speed, pitch preserved). Duration
   * thresholds are interpreted in song time. Default 1.
   */
  timeScale?: number;
  /**
   * Also return `result.scores`: decoding frames, label vocabulary, per-frame emission
   * log-likelihoods (Float32Array, transferred) and the detected key. Default false.
   */
  includeScores?: boolean;
}

/**
 * Analyse audio without building levels: chords + beats in seconds of the INPUT audio (not song
 * time when `timeScale` != 1). Used by the YouTube quick scan, which maps times itself.
 */
export function analyzeAudioRaw(
  input: AnalysisInput,
  onProgress?: (p: AnalysisProgress) => void,
  options: AnalyzeAudioRawOptions = {},
): Promise<RawAnalysis> {
  const req: AnalyzeRequest['options'] = { raw: true, timeScale: options.timeScale };
  if (options.includeScores) req.includeScores = true;
  return runWorker(input, req, onProgress, options.signal, (msg) =>
    msg.type === 'raw-result' ? { value: msg.result } : null,
  );
}

function runWorker<T>(
  input: AnalysisInput,
  requestOptions: AnalyzeRequest['options'],
  onProgress: ((p: AnalysisProgress) => void) | undefined,
  signal: AbortSignal | undefined,
  pick: (msg: AnalysisResponse) => { value: T } | null,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const { samples, sampleRate } = toMono(input);
    let worker: Worker;
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (ev: MessageEvent<AnalysisResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        onProgress?.({ stage: msg.stage, progress: msg.progress });
        return;
      }
      if (msg.type === 'error') {
        cleanup();
        reject(new Error(msg.message));
        return;
      }
      const picked = pick(msg);
      if (picked) {
        cleanup();
        resolve(picked.value);
      }
    };
    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      cleanup();
      reject(new Error(ev.message || 'Analysis worker failed to start'));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error('Analysis worker sent an unreadable message'));
    };

    const req: AnalyzeRequest = { type: 'analyze', samples, sampleRate };
    if (requestOptions) req.options = requestOptions;
    worker.postMessage(req, [samples.buffer]);
  });
}

function abortError(): Error {
  return typeof DOMException === 'function'
    ? new DOMException('Analysis aborted', 'AbortError')
    : Object.assign(new Error('Analysis aborted'), { name: 'AbortError' });
}
