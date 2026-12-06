/**
 * The stem-separation model file: where it comes from, downloading it once (with progress and
 * resume-on-retry), verifying it, and keeping it on this device.
 *
 * The weights are NOT shipped with Guitar Zero: the user's browser downloads them from Hugging Face
 * after the UI has shown `modelInfo` (size, source, licence status) and the user agreed. They are
 * stored in Cache Storage (preferred for large binaries), or in IndexedDB where Cache Storage is
 * missing or refuses the write.
 */
import { openDB, type IDBPDatabase } from 'idb';
import { abortError } from './pipeline';

export interface ModelInfo {
  /** Stable id of this exact file (changes when the URL/revision changes). */
  id: string;
  /** Human-readable name for the UI. */
  name: string;
  /** Direct download URL, pinned to a repository commit. */
  url: string;
  /** Exact file size in bytes. */
  bytes: number;
  /** Hex SHA-256 of the file (from the Hugging Face LFS pointer; re-checked in CI). */
  sha256?: string;
  /** Page the user can open to see where the file comes from. */
  source: string;
  /** Licence status, to show before the first download. */
  licenceNote: string;
}

/**
 * htdemucs_6s (Demucs v4 hybrid transformer, 6 stems: drums, bass, other, vocals, guitar, piano),
 * the WebGPU-compatible constant-folded copy of StemSplitio/htdemucs-6s-onnx (fp32 weights,
 * opset 17, I/O `mix [1,2,343980] → stems [1,6,2,343980]`).
 */
export const modelInfo: ModelInfo = {
  id: 'htdemucs_6s@kramp-0c850a01',
  name: 'Demucs htdemucs_6s (ONNX)',
  url: 'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx/resolve/0c850a01007f48d94900b21b49a0d0ae1a17239f/htdemucs_6s.onnx',
  bytes: 284_797_240,
  sha256: 'a3f5050696cda4b2344d465123acb21ee699dad7d0634dba1d282497a04ac86a',
  source: 'https://huggingface.co/kramp/htdemucs-6s-webgpu-onnx',
  licenceNote:
    'The separation model (Demucs htdemucs_6s by Meta AI, converted to ONNX by third parties) is not part of ' +
    'Guitar Zero: your browser downloads it from Hugging Face (about 285 MB, once) and keeps it on this device. ' +
    'The Demucs code is MIT-licensed, but the trained weights come with no explicit licence grant, so their ' +
    'licence is unverified. The Guitar Zero maintainer has accepted that risk; download only if you are OK with it.',
};

export type ModelStorage = 'cache' | 'idb' | 'memory';

export interface ModelHandle {
  info: ModelInfo;
  /** Where the bytes live. 'memory' = could not be stored (quota), only usable this session. */
  storage: ModelStorage;
  /** The model file (cheap to post to a Worker: Blobs are passed by reference). */
  blob: Blob;
}

export interface ModelProgress {
  loaded: number;
  total: number;
}

const CACHE_PREFIX = 'gz-stems-model-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const IDB_NAME = 'gz-stems-model';
const IDB_STORE = 'files';
const MAX_ATTEMPTS = 6;
/** Merge small network chunks into Blob parts of about this size (lets the browser page them out). */
const PART_BYTES = 16 * 1024 * 1024;

/** Dependencies, injectable for tests. */
export interface ModelEnv {
  fetch: typeof fetch;
  caches?: CacheStorage;
  /** Set to false to skip the IndexedDB fallback. */
  indexedDB?: boolean;
  subtle?: SubtleCrypto;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultEnv(): ModelEnv {
  const g = globalThis as typeof globalThis & { caches?: CacheStorage };
  return {
    fetch: (...args) => g.fetch(...args),
    caches: typeof g.caches === 'object' ? g.caches : undefined,
    indexedDB: typeof g.indexedDB === 'object',
    subtle: g.crypto?.subtle,
    sleep: abortableSleep,
  };
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class HttpError extends Error {
  constructor(public status: number) {
    super(`Model download failed (HTTP ${status})`);
  }
}

/** The server sent something that is not the expected file: retrying will not help. */
class WrongFileError extends Error {}

function isRetryable(err: unknown): boolean {
  if (err instanceof WrongFileError) return false;
  if (err instanceof HttpError) return err.status === 408 || err.status === 429 || err.status >= 500;
  return !(err instanceof Error && err.name === 'AbortError');
}

/**
 * Download `info.url`. On a network error or 5xx the download resumes from the last byte received
 * (HTTP Range); if the server ignores the Range header it starts over.
 */
export async function downloadModel(
  info: ModelInfo,
  onProgress?: (p: ModelProgress) => void,
  signal?: AbortSignal,
  env: ModelEnv = defaultEnv(),
): Promise<Blob> {
  const parts: BlobPart[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let loaded = 0;
  const flush = () => {
    if (pending.length === 0) return;
    parts.push(new Blob(pending as BlobPart[]));
    pending = [];
    pendingBytes = 0;
  };
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw abortError();
    if (attempt > 0) await env.sleep(Math.min(16000, 1000 * 2 ** (attempt - 1)), signal);
    try {
      const headers: Record<string, string> = {};
      if (loaded > 0) headers.Range = `bytes=${loaded}-`;
      const res = await env.fetch(info.url, { signal, headers, cache: 'no-store' });
      if (!res.ok) throw new HttpError(res.status);
      if (loaded > 0 && res.status !== 206) {
        // Range not honoured: start over.
        parts.length = 0;
        pending = [];
        pendingBytes = 0;
        loaded = 0;
      }
      if (!res.body) throw new Error('Model download failed (empty response)');
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        pending.push(value);
        pendingBytes += value.length;
        loaded += value.length;
        if (pendingBytes >= PART_BYTES) flush();
        if (loaded > info.bytes) throw new WrongFileError(`Model download is larger than expected (${loaded} > ${info.bytes} bytes)`);
        onProgress?.({ loaded, total: info.bytes });
      }
      flush();
      // A body that ends early (dropped connection) is retried from where it stopped.
      if (loaded !== info.bytes) throw new Error(`Model download incomplete (${loaded} of ${info.bytes} bytes)`);
      return new Blob(parts, { type: 'application/octet-stream' });
    } catch (err) {
      if (signal?.aborted) throw abortError();
      if (!isRetryable(err)) throw err;
      flush();
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Model download failed');
}

/** Hex SHA-256 of a Blob (needs the whole file in memory once). */
export async function sha256Hex(blob: Blob, subtle: SubtleCrypto): Promise<string> {
  const digest = await subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------------------------------ */
/* Storage                                                                                     */
/* ------------------------------------------------------------------------------------------ */

let idbPromise: Promise<IDBPDatabase> | null = null;
function idb(): Promise<IDBPDatabase> {
  idbPromise ??= openDB(IDB_NAME, 1, {
    upgrade(d) {
      if (!d.objectStoreNames.contains(IDB_STORE)) d.createObjectStore(IDB_STORE);
    },
  }).catch((err) => {
    idbPromise = null;
    throw err;
  });
  return idbPromise;
}

async function readCache(info: ModelInfo, env: ModelEnv): Promise<Blob | null> {
  if (!env.caches) return null;
  try {
    if (!(await env.caches.has(CACHE_NAME))) return null; // don't create an empty cache just to look
    const cache = await env.caches.open(CACHE_NAME);
    const res = await cache.match(info.url);
    if (!res) return null;
    const blob = await res.blob();
    if (blob.size === info.bytes) return blob;
    await cache.delete(info.url);
  } catch {
    // Cache Storage unavailable (e.g. some private modes): fall through.
  }
  return null;
}

async function readIdb(info: ModelInfo, env: ModelEnv): Promise<Blob | null> {
  if (!env.indexedDB) return null;
  try {
    const d = await idb();
    const v: unknown = await d.get(IDB_STORE, info.url);
    if (v instanceof Blob && v.size === info.bytes) return v;
    if (v !== undefined) await d.delete(IDB_STORE, info.url);
  } catch {
    // IndexedDB unavailable.
  }
  return null;
}

async function writeCache(info: ModelInfo, blob: Blob, env: ModelEnv): Promise<boolean> {
  if (!env.caches) return false;
  try {
    const cache = await env.caches.open(CACHE_NAME);
    await cache.put(
      info.url,
      new Response(blob, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(blob.size) } }),
    );
    return true;
  } catch {
    return false;
  }
}

async function writeIdb(info: ModelInfo, blob: Blob, env: ModelEnv): Promise<boolean> {
  if (!env.indexedDB) return false;
  try {
    const d = await idb();
    await d.put(IDB_STORE, blob, info.url);
    return true;
  } catch {
    return false;
  }
}

/** Drop caches of other model versions / URLs (after a model upgrade). */
async function pruneOld(info: ModelInfo, env: ModelEnv): Promise<void> {
  try {
    if (env.caches) {
      for (const name of await env.caches.keys()) if (name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME) await env.caches.delete(name);
      const cache = await env.caches.open(CACHE_NAME);
      for (const req of await cache.keys()) if (req.url !== info.url) await cache.delete(req);
    }
    if (env.indexedDB) {
      const d = await idb();
      for (const key of await d.getAllKeys(IDB_STORE)) if (key !== info.url) await d.delete(IDB_STORE, key);
    }
  } catch {
    // Best effort.
  }
}

/** The stored model, or null if it has not been downloaded (or is damaged). */
export async function getStoredModel(info: ModelInfo = modelInfo, env: ModelEnv = defaultEnv()): Promise<ModelHandle | null> {
  const fromCache = await readCache(info, env);
  if (fromCache) return { info, storage: 'cache', blob: fromCache };
  const fromIdb = await readIdb(info, env);
  if (fromIdb) return { info, storage: 'idb', blob: fromIdb };
  return null;
}

/** True if the model is already on this device (no download needed). */
export async function isModelDownloaded(info: ModelInfo = modelInfo, env: ModelEnv = defaultEnv()): Promise<boolean> {
  return (await getStoredModel(info, env)) !== null;
}

let memoryCopy: ModelHandle | null = null;

/**
 * Resolve with the model, downloading it first if needed (show `modelInfo` to the user BEFORE
 * calling this when `isModelDownloaded()` is false). Verifies size and SHA-256.
 */
export async function ensureModel(
  onProgress?: (p: ModelProgress) => void,
  signal?: AbortSignal,
  info: ModelInfo = modelInfo,
  env: ModelEnv = defaultEnv(),
): Promise<ModelHandle> {
  const stored = await getStoredModel(info, env);
  if (stored) return stored;
  if (memoryCopy && memoryCopy.info.url === info.url) return memoryCopy;
  await pruneOld(info, env);
  const blob = await downloadModel(info, onProgress, signal, env);
  if (info.sha256 && env.subtle) {
    const got = await sha256Hex(blob, env.subtle);
    if (got !== info.sha256) throw new Error(`Model file is corrupt (SHA-256 ${got.slice(0, 12)}…, expected ${info.sha256.slice(0, 12)}…)`);
  }
  if (signal?.aborted) throw abortError();
  if (await writeCache(info, blob, env)) return { info, storage: 'cache', blob };
  if (await writeIdb(info, blob, env)) return { info, storage: 'idb', blob };
  memoryCopy = { info, storage: 'memory', blob };
  return memoryCopy;
}

/** Remove the downloaded model from this device. */
export async function deleteModel(env: ModelEnv = defaultEnv()): Promise<void> {
  memoryCopy = null;
  if (env.caches) {
    try {
      for (const name of await env.caches.keys()) if (name.startsWith(CACHE_PREFIX)) await env.caches.delete(name);
    } catch {
      // ignore
    }
  }
  if (env.indexedDB) {
    try {
      const d = await idb();
      await d.clear(IDB_STORE);
    } catch {
      // ignore
    }
  }
}
