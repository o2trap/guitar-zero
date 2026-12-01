import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteModel, downloadModel, ensureModel, getStoredModel, isModelDownloaded, modelInfo, sha256Hex, type ModelEnv, type ModelInfo } from './model';

const BYTES = 100_000;
const DATA = Uint8Array.from({ length: BYTES }, (_, i) => (i * 31 + 7) & 0xff);

async function infoFor(data: Uint8Array, url = 'https://example.test/model.onnx'): Promise<ModelInfo> {
  return { ...modelInfo, url, bytes: data.length, sha256: await sha256Hex(new Blob([data]), crypto.subtle) };
}

/** Minimal Cache Storage: stores bodies, returns fresh Responses. */
class FakeCaches {
  stores = new Map<string, Map<string, Blob>>();
  failPut = false;
  async open(name: string) {
    let m = this.stores.get(name);
    if (!m) this.stores.set(name, (m = new Map()));
    const store = m;
    const fail = () => this.failPut;
    return {
      match: async (url: string) => (store.has(url) ? new Response(store.get(url)) : undefined),
      put: async (url: string, res: Response) => {
        if (fail()) throw new DOMException('quota', 'QuotaExceededError');
        store.set(url, await res.blob());
      },
      delete: async (req: string | { url: string }) => store.delete(typeof req === 'string' ? req : req.url),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  }
  async has(name: string) {
    return this.stores.has(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

interface FetchPlan {
  /** Bytes to send before the connection "drops" (per call); undefined = all. */
  cutAt?: number;
  status?: number;
  ignoreRange?: boolean;
  body?: Uint8Array;
}

function fakeFetch(plans: FetchPlan[], data = DATA) {
  const calls: Array<{ range?: string }> = [];
  const fn = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const plan = plans[Math.min(calls.length, plans.length - 1)];
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    calls.push({ range });
    if (plan.status && plan.status >= 400) return new Response('nope', { status: plan.status });
    const src = plan.body ?? data;
    let start = 0;
    if (range && !plan.ignoreRange) start = Number(/bytes=(\d+)-/.exec(range)![1]);
    const slice = src.subarray(start);
    const cut = plan.cutAt;
    const end = cut === undefined ? slice.length : Math.min(cut, slice.length);
    let o = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (o < end) {
          ctrl.enqueue(slice.slice(o, Math.min(end, o + 8192)));
          o += 8192;
        } else if (cut !== undefined && cut < slice.length) ctrl.error(new TypeError('network error'));
        else ctrl.close();
      },
    });
    return new Response(stream, { status: range && !plan.ignoreRange ? 206 : 200 });
  });
  return { fn, calls };
}

function env(fetchFn: typeof fetch, caches?: FakeCaches, idb = true): ModelEnv {
  return { fetch: fetchFn, caches: caches as unknown as CacheStorage, indexedDB: idb, subtle: crypto.subtle, sleep: async () => {} };
}

async function bytesOf(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

afterEach(async () => {
  await deleteModel(env(fetch, undefined, true));
});

describe('modelInfo', () => {
  it('pins a Hugging Face revision and states the licence status', () => {
    expect(modelInfo.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\/.+\.onnx$/);
    expect(modelInfo.bytes).toBeGreaterThan(100e6);
    expect(modelInfo.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(modelInfo.licenceNote).toMatch(/unverified/i);
    expect(modelInfo.licenceNote).toMatch(/Hugging Face/);
  });
});

describe('downloadModel', () => {
  it('downloads with progress', async () => {
    const info = await infoFor(DATA);
    const { fn } = fakeFetch([{}]);
    const seen: number[] = [];
    const blob = await downloadModel(info, (p) => seen.push(p.loaded), undefined, env(fn as typeof fetch));
    expect(await bytesOf(blob)).toEqual(DATA);
    expect(seen[seen.length - 1]).toBe(BYTES);
    expect(seen.every((v, i) => i === 0 || v >= seen[i - 1])).toBe(true);
  });

  it('resumes with a Range request after a dropped connection', async () => {
    const info = await infoFor(DATA);
    const { fn, calls } = fakeFetch([{ cutAt: 40_000 }, { cutAt: 30_000 }, {}]);
    const blob = await downloadModel(info, undefined, undefined, env(fn as typeof fetch));
    expect(await bytesOf(blob)).toEqual(DATA);
    expect(calls.map((c) => c.range)).toEqual([undefined, 'bytes=40000-', 'bytes=70000-']);
  });

  it('starts over when the server ignores Range', async () => {
    const info = await infoFor(DATA);
    const { fn } = fakeFetch([{ cutAt: 50_000 }, { ignoreRange: true }]);
    const blob = await downloadModel(info, undefined, undefined, env(fn as typeof fetch));
    expect(await bytesOf(blob)).toEqual(DATA);
  });

  it('retries 5xx but not 404', async () => {
    const info = await infoFor(DATA);
    const a = fakeFetch([{ status: 503 }, {}]);
    expect((await downloadModel(info, undefined, undefined, env(a.fn as typeof fetch))).size).toBe(BYTES);
    const b = fakeFetch([{ status: 404 }]);
    await expect(downloadModel(info, undefined, undefined, env(b.fn as typeof fetch))).rejects.toThrow(/HTTP 404/);
    expect(b.calls.length).toBe(1);
  });

  it('rejects a file of the wrong size without retrying', async () => {
    const info = await infoFor(DATA);
    const big = new Uint8Array(BYTES + 10);
    const { fn, calls } = fakeFetch([{ body: big }]);
    await expect(downloadModel(info, undefined, undefined, env(fn as typeof fetch))).rejects.toThrow(/larger than expected/);
    expect(calls.length).toBe(1);
  });

  it('gives up after repeated failures, and honours abort', async () => {
    const info = await infoFor(DATA);
    const { fn, calls } = fakeFetch([{ status: 500 }]);
    await expect(downloadModel(info, undefined, undefined, env(fn as typeof fetch))).rejects.toThrow(/HTTP 500/);
    expect(calls.length).toBe(6);
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(downloadModel(info, undefined, ctrl.signal, env(fn as typeof fetch))).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('ensureModel / storage', () => {
  it('downloads once, verifies sha256, stores in Cache Storage and reuses it', async () => {
    const info = await infoFor(DATA);
    const caches = new FakeCaches();
    const { fn, calls } = fakeFetch([{}]);
    const e = env(fn as typeof fetch, caches);
    expect(await isModelDownloaded(info, e)).toBe(false);
    const h = await ensureModel(undefined, undefined, info, e);
    expect(h.storage).toBe('cache');
    expect(await bytesOf(h.blob)).toEqual(DATA);
    const again = await ensureModel(undefined, undefined, info, e);
    expect(again.storage).toBe('cache');
    expect(calls.length).toBe(1);
    expect(await isModelDownloaded(info, e)).toBe(true);
  });

  it('rejects a corrupt download (sha256 mismatch) and stores nothing', async () => {
    const info = { ...(await infoFor(DATA)), sha256: '0'.repeat(64) };
    const caches = new FakeCaches();
    const { fn } = fakeFetch([{}]);
    const e = env(fn as typeof fetch, caches);
    await expect(ensureModel(undefined, undefined, info, e)).rejects.toThrow(/corrupt/);
    expect(await getStoredModel(info, e)).toBeNull();
  });

  it('falls back to IndexedDB when Cache Storage refuses the write', async () => {
    const info = await infoFor(DATA, 'https://example.test/idb.onnx');
    const caches = new FakeCaches();
    caches.failPut = true;
    const { fn } = fakeFetch([{}]);
    const e = env(fn as typeof fetch, caches);
    const h = await ensureModel(undefined, undefined, info, e);
    expect(h.storage).toBe('idb');
    const stored = await getStoredModel(info, e);
    expect(stored?.storage).toBe('idb');
    expect(stored && (await bytesOf(stored.blob))).toEqual(DATA);
  });

  it('keeps a memory copy when nothing can be stored', async () => {
    const info = await infoFor(DATA, 'https://example.test/mem.onnx');
    const { fn, calls } = fakeFetch([{}]);
    const e = env(fn as typeof fetch, undefined, false);
    expect((await ensureModel(undefined, undefined, info, e)).storage).toBe('memory');
    expect((await ensureModel(undefined, undefined, info, e)).storage).toBe('memory');
    expect(calls.length).toBe(1);
  });

  it('ignores a damaged cached copy (wrong size) and deleteModel clears everything', async () => {
    const info = await infoFor(DATA);
    const caches = new FakeCaches();
    const cache = await caches.open('gz-stems-model-v1');
    await cache.put(info.url, new Response(new Uint8Array(10)));
    const e = env(fakeFetch([{}]).fn as typeof fetch, caches);
    expect(await getStoredModel(info, e)).toBeNull();
    await ensureModel(undefined, undefined, info, e);
    expect(await isModelDownloaded(info, e)).toBe(true);
    await deleteModel(e);
    expect(await isModelDownloaded(info, e)).toBe(false);
    expect(await caches.keys()).toEqual([]);
  });

  it('prunes caches of older model versions before downloading', async () => {
    const info = await infoFor(DATA);
    const caches = new FakeCaches();
    await (await caches.open('gz-stems-model-v0')).put('https://old/model.onnx', new Response('x'));
    await (await caches.open('gz-stems-model-v1')).put('https://old/other.onnx', new Response('x'));
    await ensureModel(undefined, undefined, info, env(fakeFetch([{}]).fn as typeof fetch, caches));
    expect(await caches.keys()).toEqual(['gz-stems-model-v1']);
    const keys = await (await caches.open('gz-stems-model-v1')).keys();
    expect(keys.map((k) => k.url)).toEqual([info.url]);
  });
});
