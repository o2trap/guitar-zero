/// <reference lib="webworker" />
/**
 * Stem-separation Web Worker (module worker), onnxruntime-web. Create with
 *   new Worker(new URL('./stems-worker.ts', import.meta.url), { type: 'module' })
 * One request per worker: separate.ts terminates it when done or aborted (which also frees the
 * model and all GPU / WASM memory at once).
 *
 * WASM runs single-threaded: the site is not cross-origin isolated (no COOP/COEP headers), so
 * there is no SharedArrayBuffer. The ORT .wasm binary is bundled by Vite and served from the app
 * origin (no CDN).
 */
import * as ort from 'onnxruntime-web';
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url';
import type { SeparateRequest, StemsResponse } from './messages';
import { makeOrtRunner } from './ortRunner';
import { ALL_STEMS_OUTPUTS, BACKING_OUTPUTS, runSeparation, toModelInput } from './pipeline';
import type { StemBackend } from './types';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: StemsResponse, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

function configureOrt(): void {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
}

async function createSession(model: Uint8Array, backend: StemBackend): Promise<{ session: ort.InferenceSession; backend: StemBackend; note?: string }> {
  const opts = (ep: StemBackend): ort.InferenceSession.SessionOptions => ({
    executionProviders: [ep],
    graphOptimizationLevel: 'all',
    // Fewer, larger allocations; we feed fixed-size segments.
    enableMemPattern: ep === 'wasm',
  });
  if (backend === 'webgpu') {
    try {
      return { session: await ort.InferenceSession.create(model, opts('webgpu')), backend: 'webgpu' };
    } catch (err) {
      const note = `WebGPU failed (${err instanceof Error ? err.message : String(err)}); using the CPU instead.`;
      return { session: await ort.InferenceSession.create(model, opts('wasm')), backend: 'wasm', note };
    }
  }
  return { session: await ort.InferenceSession.create(model, opts('wasm')), backend: 'wasm' };
}

ctx.onmessage = async (ev: MessageEvent<SeparateRequest>) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'separate') return;
  try {
    configureOrt();
    post({ type: 'status', stage: 'loading-model', backend: msg.backend });
    const t0 = performance.now();
    const { left, right } = toModelInput({ left: msg.left, right: msg.right, sampleRate: msg.sampleRate });
    let bytes: Uint8Array | null = new Uint8Array(await msg.model.arrayBuffer());
    const created = await createSession(bytes, msg.backend);
    bytes = null; // let the JS copy of the weights be collected
    post({ type: 'status', stage: 'separating', backend: created.backend, note: created.note });
    const outputs = await runSeparation(left, right, makeOrtRunner(ort, created.session), msg.outputs === 'backing' ? BACKING_OUTPUTS : ALL_STEMS_OUTPUTS, {
      onProgress: (p) => post({ type: 'progress', ...p }),
    });
    await created.session.release();
    const transfer: Transferable[] = [];
    for (const b of Object.values(outputs)) transfer.push(b.left.buffer, b.right.buffer);
    post({ type: 'result', outputs, backend: created.backend, seconds: (performance.now() - t0) / 1000 }, transfer);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : `Stem separation failed (${String(err)})` });
  }
};
