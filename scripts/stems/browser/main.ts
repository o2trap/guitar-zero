/**
 * Browser harness for scripts/stems/browser-smoke.mjs: drives the REAL browser path
 * (src/stems/separate.ts -> module Worker -> onnxruntime-web, bundled by Vite) in headless Chrome.
 * Not part of the app.
 */
import { encodeBacking } from '../../../src/stems/backing';
import { modelInfo, type ModelHandle } from '../../../src/stems/model';
import { separateBacking } from '../../../src/stems/separate';
import { getStemSupport } from '../../../src/stems/support';
import type { StemBackend } from '../../../src/stems/types';

function signal(n: number, sr: number, seed: number): Float32Array {
  const out = new Float32Array(n);
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a * 1664525 + 1013904223) >>> 0;
    const t = i / sr;
    // Strummed-ish tones with a beat envelope, plus noise.
    const env = Math.exp(-((t * 2) % 1) * 4);
    out[i] = 0.3 * env * (Math.sin(2 * Math.PI * 196 * t) + 0.5 * Math.sin(2 * Math.PI * 247 * t)) + 0.1 * ((a / 4294967296) * 2 - 1);
  }
  return out;
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length));

async function loadModel(url: string): Promise<ModelHandle> {
  const blob = await (await fetch(url)).blob();
  return { info: { ...modelInfo, url, bytes: blob.size }, storage: 'memory', blob };
}

const api = {
  async support() {
    return getStemSupport();
  },

  async separate(modelUrl: string, backend: StemBackend, seconds: number, sampleRate: number) {
    const model = await loadModel(modelUrl);
    const n = Math.round(seconds * sampleRate);
    const left = signal(n, sampleRate, 1);
    const right = signal(n, sampleRate, 2);
    const statuses: unknown[] = [];
    const progress: Array<{ done: number; total: number; etaSec: number }> = [];
    const t0 = performance.now();
    const r = await separateBacking({ left, right, sampleRate }, (p) => progress.push(p), undefined, {
      backend,
      model,
      onStatus: (s) => statuses.push(s),
    });
    const ms = performance.now() - t0;
    // When the input is already 44.1 kHz, report how close backing + guitar is to the input.
    let recon: number | null = null;
    if (sampleRate === 44100) {
      let err = 0;
      for (let i = 0; i < n; i++) err += (r.backing.left[i] + r.guitar.left[i] - left[i]) ** 2;
      recon = 10 * Math.log10(left.reduce((s, v) => s + v * v, 0) / Math.max(err, 1e-30));
    }
    return {
      ms,
      statuses,
      progressEvents: progress.length,
      lastProgress: progress[progress.length - 1],
      inputLength: n,
      outputLength: r.backing.left.length,
      outputRate: r.backing.sampleRate,
      rmsIn: rms(left),
      rmsBacking: rms(r.backing.left),
      rmsGuitar: rms(r.guitar.left),
      reconstructionDb: recon,
      callerBufferIntact: left.length === n,
    };
  },

  /** Same input through WASM and through `backend`: how close are the backings (SNR, dB)? */
  async compare(modelUrl: string, backend: StemBackend, seconds: number) {
    const model = await loadModel(modelUrl);
    const n = Math.round(seconds * 44100);
    const input = { left: signal(n, 44100, 7), right: signal(n, 44100, 8), sampleRate: 44100 };
    const t0 = performance.now();
    const ref = await separateBacking(input, undefined, undefined, { backend: 'wasm', model });
    const t1 = performance.now();
    const statuses: unknown[] = [];
    const got = await separateBacking(input, undefined, undefined, { backend, model, onStatus: (s) => statuses.push(s) });
    const t2 = performance.now();
    let e = 0;
    let d = 0;
    for (let i = 0; i < n; i++) {
      e += ref.backing.left[i] ** 2 + ref.guitar.left[i] ** 2;
      d += (ref.backing.left[i] - got.backing.left[i]) ** 2 + (ref.guitar.left[i] - got.guitar.left[i]) ** 2;
    }
    return { wasmMs: t1 - t0, backendMs: t2 - t1, statuses, snrDb: 10 * Math.log10(e / Math.max(d, 1e-30)) };
  },

  async abortTest(modelUrl: string, backend: StemBackend) {
    const model = await loadModel(modelUrl);
    const n = 44100 * 30;
    const ctrl = new AbortController();
    const t0 = performance.now();
    try {
      await separateBacking({ left: signal(n, 44100, 3), right: signal(n, 44100, 4), sampleRate: 44100 }, (p) => {
        if (p.done >= 1) ctrl.abort();
      }, ctrl.signal, { backend, model });
      return { aborted: false, ms: performance.now() - t0 };
    } catch (e) {
      return { aborted: (e as Error).name === 'AbortError', error: String(e), ms: performance.now() - t0 };
    }
  },

  async encode() {
    const sr = 44100;
    const n = sr * 3;
    const b = { left: signal(n, sr, 5), right: signal(n, sr, 6), sampleRate: sr };
    const blob = await encodeBacking(b);
    const ctx = new AudioContext({ sampleRate: 48000 });
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    await ctx.close();
    // Alignment: cross-correlate the first second of the decoded left channel with the source.
    const src = b.left;
    const dec = decoded.getChannelData(0);
    const ratio = decoded.sampleRate / sr;
    let best = 0;
    let bestLag = 0;
    for (let lag = -400; lag <= 400; lag++) {
      let s = 0;
      for (let i = 2000; i < 46000; i += 3) {
        const j = Math.round(i * ratio) + lag;
        if (j >= 0 && j < dec.length) s += src[i] * dec[j];
      }
      if (s > best) {
        best = s;
        bestLag = lag;
      }
    }
    return { type: blob.type, bytes: blob.size, decodedSeconds: decoded.duration, decodedRate: decoded.sampleRate, lagSamples48k: bestLag };
  },
};

(window as unknown as { stems: typeof api }).stems = api;
document.title = 'ready';
