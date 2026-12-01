import { describe, expect, it } from 'vitest';
import { estimateSecondsPerMinute, getStemSupport, isAppleMobile, SEGMENTS_PER_MINUTE, type SupportEnv } from './support';

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

function gpu(adapter: object | null | 'throw') {
  return {
    requestAdapter: async () => {
      if (adapter === 'throw') throw new Error('boom');
      return adapter;
    },
  };
}

const GOOD_ADAPTER = { info: { vendor: 'nvidia', architecture: 'ampere' }, limits: { maxStorageBufferBindingSize: 2 ** 31 }, features: { has: () => false } };

function env(over: Partial<SupportEnv> = {}): SupportEnv {
  return {
    gpu: gpu(GOOD_ADAPTER),
    deviceMemory: 8,
    hardwareConcurrency: 8,
    userAgent: DESKTOP_UA,
    maxTouchPoints: 0,
    hasWorker: true,
    hasWasm: true,
    ...over,
  };
}

describe('getStemSupport', () => {
  it('picks WebGPU with a real adapter (no shader-f16 needed: the model is fp32)', async () => {
    const s = await getStemSupport(env());
    expect(s).toMatchObject({ ok: true, backend: 'webgpu' });
    expect(s.estSecondsPerMinute).toBeGreaterThan(0);
    expect(s.adapter).toContain('nvidia');
  });

  it('falls back to WASM on a strong machine without WebGPU, with a slowness caution', async () => {
    for (const g of [undefined, gpu(null), gpu('throw'), gpu({ ...GOOD_ADAPTER, isFallbackAdapter: true }), gpu({ info: { isFallbackAdapter: true } })]) {
      const s = await getStemSupport(env({ gpu: g }));
      expect(s).toMatchObject({ ok: true, backend: 'wasm' });
      expect(s.reason).toMatch(/CPU/);
      expect(s.estSecondsPerMinute!).toBeGreaterThan(estimateSecondsPerMinute('webgpu'));
    }
  });

  it('works when deviceMemory is unknown (Firefox, Safari)', async () => {
    expect(await getStemSupport(env({ deviceMemory: undefined }))).toMatchObject({ ok: true, backend: 'webgpu' });
    expect(await getStemSupport(env({ deviceMemory: undefined, gpu: undefined }))).toMatchObject({ ok: true, backend: 'wasm' });
  });

  it('refuses weak devices with a reason pointing to Quick scan', async () => {
    for (const e of [env({ deviceMemory: 2 }), env({ hardwareConcurrency: 1 }), env({ gpu: undefined, deviceMemory: 4 }), env({ gpu: undefined, hardwareConcurrency: 2 })]) {
      const s = await getStemSupport(e);
      expect(s.ok).toBe(false);
      expect(s.backend).toBeNull();
      expect(s.reason).toMatch(/Quick scan/);
    }
  });

  it('refuses iPhone and iPad (incl. iPadOS posing as a Mac), even with WebGPU', async () => {
    expect(await getStemSupport(env({ userAgent: IPHONE_UA, maxTouchPoints: 5 }))).toMatchObject({ ok: false, backend: null });
    const ipad = await getStemSupport(env({ userAgent: IPAD_AS_MAC_UA, maxTouchPoints: 5 }));
    expect(ipad.ok).toBe(false);
    expect(ipad.reason).toMatch(/iPhone and iPad/);
    // A real Mac (no touch points) is fine.
    expect(await getStemSupport(env({ userAgent: IPAD_AS_MAC_UA, maxTouchPoints: 0 }))).toMatchObject({ ok: true });
  });

  it('refuses without Workers or WebAssembly', async () => {
    expect((await getStemSupport(env({ hasWorker: false }))).ok).toBe(false);
    expect((await getStemSupport(env({ hasWasm: false }))).ok).toBe(false);
  });

  it('rejects adapters below the WebGPU default storage-buffer limit', async () => {
    const s = await getStemSupport(env({ gpu: gpu({ limits: { maxStorageBufferBindingSize: 64 * 1024 * 1024 } }) }));
    expect(s.backend).toBe('wasm');
  });
});

describe('estimates', () => {
  it('scale with segments per minute', () => {
    expect(SEGMENTS_PER_MINUTE).toBeCloseTo(10.26, 1);
    expect(estimateSecondsPerMinute('wasm', 4)).toBeGreaterThan(estimateSecondsPerMinute('wasm', 16));
  });

  it('detects Apple mobile user agents', () => {
    expect(isAppleMobile(IPHONE_UA, 5)).toBe(true);
    expect(isAppleMobile(IPAD_AS_MAC_UA, 5)).toBe(true);
    expect(isAppleMobile(IPAD_AS_MAC_UA, 0)).toBe(false);
    expect(isAppleMobile(DESKTOP_UA, 0)).toBe(false);
  });
});
