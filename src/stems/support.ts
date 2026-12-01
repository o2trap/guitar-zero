/**
 * Can this device run stem separation, on which backend, and roughly how fast?
 *
 * - WebGPU (onnxruntime-web WebGPU EP) when a real (non-fallback) GPU adapter is available. The
 *   model computes in fp32, so `shader-f16` is NOT required.
 * - Otherwise single-threaded WASM (the site is not cross-origin isolated: no SharedArrayBuffer,
 *   so no WASM threads). Works, but is slow: only offered on reasonably strong devices.
 * - Refused on weak devices (little RAM, few cores) and on iPhone/iPad, whose browsers kill tabs
 *   that use as much memory as the model needs (~1.5–2.5 GB peak).
 */
import { SEGMENT_SAMPLES, MODEL_SAMPLE_RATE, OVERLAP_FRACTION, type StemBackend } from './types';

export interface StemSupport {
  ok: boolean;
  backend: StemBackend | null;
  /** Why it is refused (ok = false), or a caution worth showing (ok = true, slow backend). */
  reason?: string;
  /** Rough processing time per minute of song audio, seconds. */
  estSecondsPerMinute?: number;
  /** GPU adapter description, when known (diagnostics). */
  adapter?: string;
}

/** Minimal WebGPU typings (TS's DOM lib does not ship them). */
interface GPUAdapterInfoLike {
  vendor?: string;
  architecture?: string;
  description?: string;
  device?: string;
  isFallbackAdapter?: boolean;
}
interface GPUAdapterLike {
  features?: { has(name: string): boolean };
  limits?: { maxStorageBufferBindingSize?: number; maxBufferSize?: number };
  info?: GPUAdapterInfoLike;
  isFallbackAdapter?: boolean;
}
interface GPULike {
  requestAdapter(options?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GPUAdapterLike | null>;
}

export interface SupportEnv {
  gpu?: GPULike;
  /** navigator.deviceMemory (GiB, Chromium only, capped at 8). */
  deviceMemory?: number;
  hardwareConcurrency?: number;
  userAgent: string;
  maxTouchPoints: number;
  hasWorker: boolean;
  hasWasm: boolean;
}

export function currentSupportEnv(): SupportEnv {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as Partial<Navigator> & {
    gpu?: GPULike;
    deviceMemory?: number;
  };
  return {
    gpu: nav.gpu,
    deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined,
    userAgent: nav.userAgent ?? '',
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    hasWorker: typeof Worker !== 'undefined',
    hasWasm: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
  };
}

/** Model segments per minute of audio (consecutive segments overlap by a quarter). */
export const SEGMENTS_PER_MINUTE = (60 * MODEL_SAMPLE_RATE) / (SEGMENT_SAMPLES * (1 - OVERLAP_FRACTION));

/**
 * Seconds per 7.8 s model segment, typical. WASM: measured with onnxruntime-web's single-threaded
 * SIMD build in Node on a GitHub Actions runner (see docs/STEMS.md); browsers are similar on a
 * mid-range laptop. WebGPU: integrated-GPU ballpark (discrete GPUs are several times faster).
 */
export const SECONDS_PER_SEGMENT: Record<StemBackend, number> = { webgpu: 3, wasm: 20 };

export function estimateSecondsPerMinute(backend: StemBackend, cores?: number): number {
  let perSegment = SECONDS_PER_SEGMENT[backend];
  // Few cores usually means an older / low-power CPU (WASM is single-threaded either way).
  if (backend === 'wasm' && cores !== undefined && cores < 8) perSegment *= 1.3;
  return Math.round(perSegment * SEGMENTS_PER_MINUTE);
}

/** iPhone / iPad (any browser: all are WebKit), incl. iPadOS that reports itself as a Mac. */
export function isAppleMobile(ua: string, touchPoints: number): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

const WEAK = 'This device is not powerful enough to separate stems (it needs about 2 GB of free memory) — use Quick scan.';

async function probeWebGPU(gpu: GPULike | undefined): Promise<GPUAdapterLike | null> {
  if (!gpu || typeof gpu.requestAdapter !== 'function') return null;
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    // A fallback adapter is a software rasteriser: slower than WASM.
    if (adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) return null;
    // The model's largest intermediate tensors are well over the 128 MiB default binding size on
    // some layers only when limits are tiny; require at least the WebGPU defaults.
    const lim = adapter.limits;
    if (lim?.maxStorageBufferBindingSize !== undefined && lim.maxStorageBufferBindingSize < 128 * 1024 * 1024) return null;
    return adapter;
  } catch {
    return null;
  }
}

function describe(adapter: GPUAdapterLike): string | undefined {
  const i = adapter.info;
  if (!i) return undefined;
  const s = [i.vendor, i.architecture, i.device, i.description].filter((x) => x).join(' ');
  return s || undefined;
}

export async function getStemSupport(env: SupportEnv = currentSupportEnv()): Promise<StemSupport> {
  if (!env.hasWorker || !env.hasWasm) {
    return { ok: false, backend: null, reason: 'This browser cannot run the separation model (it needs Web Workers and WebAssembly) — use Quick scan.' };
  }
  if (isAppleMobile(env.userAgent, env.maxTouchPoints)) {
    return {
      ok: false,
      backend: null,
      reason: 'iPhone and iPad browsers limit how much memory a page may use, and stem separation needs more — use Quick scan.',
    };
  }
  const mem = env.deviceMemory;
  const cores = env.hardwareConcurrency;
  if ((mem !== undefined && mem < 4) || (cores !== undefined && cores < 2)) {
    return { ok: false, backend: null, reason: WEAK };
  }
  const adapter = await probeWebGPU(env.gpu);
  if (adapter) {
    return { ok: true, backend: 'webgpu', estSecondsPerMinute: estimateSecondsPerMinute('webgpu', cores), adapter: describe(adapter) };
  }
  // WASM fallback: single-threaded and memory hungry, so only on clearly capable machines.
  if ((cores !== undefined && cores < 4) || (mem !== undefined && mem < 8)) {
    return { ok: false, backend: null, reason: `No usable GPU (WebGPU) here, and this device is too slow to separate on the CPU — use Quick scan.` };
  }
  const est = estimateSecondsPerMinute('wasm', cores);
  return {
    ok: true,
    backend: 'wasm',
    estSecondsPerMinute: est,
    reason: `No usable GPU (WebGPU) in this browser: separation runs on the CPU and takes about ${Math.round(est / 60)} min per minute of song.`,
  };
}
