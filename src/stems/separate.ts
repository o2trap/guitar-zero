/**
 * Main-thread entry point for stem separation. Runs Demucs htdemucs_6s (onnxruntime-web) in a
 * module Web Worker, one worker per call, terminated when done or aborted.
 *
 * The model must already be on the device: call `ensureModel()` (model.ts) first, after showing
 * the user `modelInfo` (size, source, licence status).
 */
import type { OutputMode, SeparateRequest, StemsResponse } from './messages';
import { getStoredModel, type ModelHandle } from './model';
import { abortError } from './pipeline';
import { getStemSupport } from './support';
import { MODEL_SAMPLE_RATE, STEM_NAMES, type SeparationInput, type SeparationProgress, type StemBackend, type Stems, type StereoBuffer } from './types';

export type { SeparationInput, SeparationProgress, StemBackend, StemName, Stems, StereoBuffer } from './types';
export { STEM_NAMES, MODEL_SAMPLE_RATE } from './types';

export interface SeparateOptions {
  /** Force a backend. Default: getStemSupport() (refuses weak devices). */
  backend?: StemBackend;
  /** Model to use. Default: the stored model (error if it has not been downloaded). */
  model?: ModelHandle;
  /** Status updates: model loading / backend actually used (WebGPU may fall back to WASM). */
  onStatus?: (s: { stage: 'loading-model' | 'separating'; backend: StemBackend; note?: string }) => void;
}

export interface BackingResult {
  /** Everything except guitar, 44.1 kHz. */
  backing: StereoBuffer & { sampleRate: number };
  /** The guitar stem, 44.1 kHz. */
  guitar: StereoBuffer & { sampleRate: number };
}

/**
 * Separate a song into the six htdemucs_6s stems (44.1 kHz stereo, same duration as the input).
 * Memory: about 6 × the input size for the result. Prefer `separateBacking` for the game.
 */
export async function separateStems(
  input: SeparationInput,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  options: SeparateOptions = {},
): Promise<Stems> {
  const out = await run(input, 'stems', onProgress, signal, options);
  const stems = {} as Stems;
  for (const name of STEM_NAMES) stems[name] = out[name];
  return stems;
}

/**
 * Same separation, but only accumulates the backing (all stems except guitar) and the guitar
 * stem: a third of `separateStems`' memory. This is what the game needs.
 */
export async function separateBacking(
  input: SeparationInput,
  onProgress?: (p: SeparationProgress) => void,
  signal?: AbortSignal,
  options: SeparateOptions = {},
): Promise<BackingResult> {
  const out = await run(input, 'backing', onProgress, signal, options);
  return {
    backing: { ...out.backing, sampleRate: MODEL_SAMPLE_RATE },
    guitar: { ...out.guitar, sampleRate: MODEL_SAMPLE_RATE },
  };
}

async function run(
  input: SeparationInput,
  outputs: OutputMode,
  onProgress: ((p: SeparationProgress) => void) | undefined,
  signal: AbortSignal | undefined,
  options: SeparateOptions,
): Promise<Record<string, StereoBuffer>> {
  if (signal?.aborted) throw abortError();
  if (input.left.length !== input.right.length) throw new RangeError('left and right must have the same length');
  if (!(input.sampleRate > 0)) throw new RangeError('invalid sample rate');
  let backend = options.backend;
  if (!backend) {
    const support = await getStemSupport();
    if (!support.ok || !support.backend) throw new Error(support.reason ?? 'Stem separation is not supported on this device.');
    backend = support.backend;
  }
  const model = options.model ?? (await getStoredModel());
  if (!model) throw new Error('The separation model has not been downloaded yet.');
  if (signal?.aborted) throw abortError();

  // Copies: the caller's buffers are never detached.
  const left = input.left.slice();
  const right = input.right === input.left ? left.slice() : input.right.slice();

  return new Promise<Record<string, StereoBuffer>>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./stems-worker.ts', import.meta.url), { type: 'module' });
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

    worker.onmessage = (ev: MessageEvent<StemsResponse>) => {
      const msg = ev.data;
      switch (msg.type) {
        case 'status':
          options.onStatus?.({ stage: msg.stage, backend: msg.backend, note: msg.note });
          return;
        case 'progress':
          onProgress?.({ done: msg.done, total: msg.total, etaSec: msg.etaSec });
          return;
        case 'error':
          cleanup();
          reject(new Error(msg.message));
          return;
        case 'result':
          cleanup();
          resolve(msg.outputs);
      }
    };
    worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      cleanup();
      reject(new Error(ev.message || 'Stem separation worker failed (out of memory?)'));
    };
    worker.onmessageerror = () => {
      cleanup();
      reject(new Error('Stem separation worker sent an unreadable message'));
    };

    const req: SeparateRequest = { type: 'separate', model: model.blob, left, right, sampleRate: input.sampleRate, backend, outputs };
    worker.postMessage(req, [left.buffer, right.buffer]);
  });
}
