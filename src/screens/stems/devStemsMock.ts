/**
 * DEV ONLY — a fake stems core (StemsApi) so the full-scan screens can be clicked through and
 * screenshotted without onnxruntime, a model download or a strong device. Loaded from main.tsx
 * behind `import.meta.env.DEV` and `?mock-stems`, so it is never part of a production build.
 *
 *   ?mock-stems              → everything works (WebGPU, model "downloads" once per page load)
 *   ?mock-stems=weak         → getStemSupport() refuses (weak device)
 *   ?mock-stems=fail         → separation fails at 60%
 *   &mock-stems-hold=0.4     → separation progress stops at 40% (screenshots)
 *   &mock-fast=8             → everything runs 8x faster
 *
 * The "separation" keeps the input as the backing and adds a soft synthetic drum + bass groove at
 * 100 bpm so play mode has something audible; nothing is really separated.
 */
import { setStemsApi, type BackingPcm, type Stems, type StemsApi } from './stemsApi';

function q(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

function num(name: string, fallback: number): number {
  const v = Number(q(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Cancelled', 'AbortError'));
      },
      { once: true },
    );
  });

/** 16-bit PCM WAV (what the real core falls back to without WebCodecs). */
export function encodeWav16(b: BackingPcm): Blob {
  const n = b.left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const dv = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  dv.setUint32(4, 36 + n * 4, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 2, true);
  dv.setUint32(24, b.sampleRate, true);
  dv.setUint32(28, b.sampleRate * 4, true);
  dv.setUint16(32, 4, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, n * 4, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    dv.setInt16(o, Math.max(-1, Math.min(1, b.left[i])) * 0x7fff, true);
    dv.setInt16(o + 2, Math.max(-1, Math.min(1, b.right[i])) * 0x7fff, true);
    o += 4;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Soft kick on every beat + bass on the 8-beat chord grid (C G Am F C G F G) at 100 bpm. */
function groove(n: number, sr: number): Float32Array {
  const out = new Float32Array(n);
  const beat = 60 / 100;
  const roots = [65.41, 98.0, 110.0, 87.31, 65.41, 98.0, 87.31, 98.0];
  for (let i = 0; i < n; i++) {
    const t = i / sr - 0.5;
    if (t < 0) continue;
    const b = t / beat;
    const inBeat = (b - Math.floor(b)) * beat;
    const kick = Math.exp(-inBeat * 18) * Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-inBeat * 30)) * inBeat);
    const f = roots[Math.floor(b / 8) % roots.length];
    const bass = 0.5 * Math.sin(2 * Math.PI * f * t) * (0.6 + 0.4 * Math.exp(-inBeat * 4));
    out[i] = 0.35 * kick + 0.18 * bass;
  }
  return out;
}

let modelCached = false;

export function installStemsMock(mode: string): void {
  console.info('[guitar-zero] stems MOCK active (dev only):', mode || 'ok');
  const fast = num('mock-fast', 1);
  const hold = Number(q('mock-stems-hold'));
  const api: StemsApi = {
    modelInfo: {
      url: 'https://huggingface.co/guitar-zero-dev-mock/htdemucs_6s-onnx/resolve/main/htdemucs_6s.onnx',
      bytes: 109_000_000,
      source: 'Hugging Face',
      licenceNote: 'Demucs code is MIT; no explicit licence was found for these pretrained weights. (Dev mock values.)',
    },
    async getStemSupport() {
      await sleep(200);
      if (mode === 'weak') return { ok: false, backend: null, reason: 'This device reports 2 GB of memory; separating stems needs at least 4 GB. Quick scan still works.' };
      return { ok: true, backend: 'webgpu', estSecondsPerMinute: 25 };
    },
    async ensureModel(onProgress, signal) {
      const total = this.modelInfo.bytes;
      if (modelCached) {
        onProgress?.({ loaded: total, total });
        return {};
      }
      const steps = 30;
      for (let i = 1; i <= steps; i++) {
        await sleep(2500 / steps / fast, signal);
        onProgress?.({ loaded: Math.round((total * i) / steps), total });
      }
      modelCached = true;
      return {};
    },
    async deleteModel() {
      modelCached = false;
    },
    async separateStems(input, onProgress, signal) {
      const total = Math.max(4, Math.ceil(input.left.length / input.sampleRate / 8));
      // Reported ETA = what a real device would take (25 s per minute); the mock itself runs faster.
      const nominal = ((input.left.length / input.sampleRate / 60) * 25 * 1000) / total;
      const per = nominal / fast / 6;
      for (let done = 0; done <= total; done++) {
        if (Number.isFinite(hold) && hold > 0 && done / total >= hold) {
          onProgress?.({ done, total, etaSec: ((total - done) * nominal) / 1000 });
          await new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }));
        }
        if (mode === 'fail' && done / total >= 0.6) throw new Error('Mock: the GPU device was lost while separating.');
        onProgress?.({ done, total, etaSec: ((total - done) * nominal) / 1000 });
        if (done < total) await sleep(per, signal);
      }
      const n = input.left.length;
      const zero = new Float32Array(n);
      const silent = { left: zero, right: zero };
      const drums = groove(n, input.sampleRate);
      const s: Stems = {
        drums: { left: drums, right: drums },
        bass: silent,
        other: { left: input.left, right: input.right },
        vocals: silent,
        guitar: silent,
        piano: silent,
      };
      return s;
    },
    makeBacking(stems) {
      const n = stems.other.left.length;
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      for (const k of ['drums', 'bass', 'other', 'vocals', 'piano'] as const) {
        const st = stems[k];
        for (let i = 0; i < n; i++) {
          left[i] += st.left[i];
          right[i] += st.right[i];
        }
      }
      return { left, right, sampleRate: 44100 };
    },
    async encodeBacking(b) {
      await sleep(300 / fast);
      return encodeWav16(b);
    },
    backingKey: (songId) => songId,
  };
  setStemsApi(api);
}
