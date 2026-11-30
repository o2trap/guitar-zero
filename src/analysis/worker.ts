/// <reference lib="webworker" />
/**
 * Analysis Web Worker (module worker). Create with:
 *   new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
 * Protocol: see ./messages.ts. One worker can serve several requests; client.ts uses one per song.
 */
import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';
import { analyzeSamples } from './essentiaAnalyzer';
import type { EssentiaInstance, EssentiaWASMModule } from './essentiaTypes';
import type { AnalysisResponse, AnalyzeRequest } from './messages';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let essentia: EssentiaInstance | null = null;

function post(msg: AnalysisResponse): void {
  ctx.postMessage(msg);
}

ctx.onmessage = (ev: MessageEvent<AnalyzeRequest>) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'analyze') return;
  try {
    if (!(msg.samples instanceof Float32Array)) throw new TypeError('samples must be a Float32Array');
    // The ES WASM build instantiates synchronously at import time (embedded binary).
    essentia ??= new Essentia(EssentiaWASM) as EssentiaInstance;
    const chart = analyzeSamples(essentia, EssentiaWASM as EssentiaWASMModule, msg.samples, msg.sampleRate, (p) =>
      post({ type: 'progress', ...p }),
    );
    post({ type: 'result', chart });
  } catch (err) {
    post({ type: 'error', message: errorMessage(err) });
  }
};

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  // Emscripten aborts sometimes throw strings or numbers (e.g. a WASM pointer for C++ exceptions).
  if (typeof err === 'string') return err;
  return `Analysis failed (${String(err)})`;
}
