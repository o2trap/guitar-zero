/**
 * HTTP helpers for the benchmark (Node 22 built-ins only): polite throttling, retries with
 * backoff (honouring Retry-After / X-RateLimit-Reset on 429), streamed downloads with md5 + size
 * verification, and Range reads that refuse to silently download a whole multi-GB file.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { dirname } from 'node:path';

const USER_AGENT = 'chord-benchmark/1 (Node.js; research evaluation)';

export class HttpError extends Error {
  constructor(message, { status = 0, retryable = false, code = 'HTTP' } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Milliseconds to wait from Retry-After / X-RateLimit-Reset headers, or null. */
function serverDelayMs(res) {
  const ra = res.headers.get('retry-after');
  if (ra) {
    const s = Number(ra);
    if (Number.isFinite(s)) return s * 1000;
    const d = Date.parse(ra);
    if (Number.isFinite(d)) return Math.max(0, d - Date.now());
  }
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 1e9) return Math.max(0, reset * 1000 - Date.now());
  return null;
}

/**
 * @param {{ minIntervalMs?: number, retries?: number, log?: (msg: string) => void }} opts
 */
export function createHttp({ minIntervalMs = 1000, retries = 6, log = console.error } = {}) {
  let last = 0;
  let requests = 0;
  let bytes = 0;

  async function throttle() {
    const wait = last + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
  }

  /** Run `attempt(n)` with retries on retryable errors. */
  async function withRetries(what, attempt) {
    let lastErr;
    for (let n = 1; n <= retries; n++) {
      try {
        await throttle();
        requests++;
        return await attempt(n);
      } catch (e) {
        lastErr = e;
        const retryable = e instanceof HttpError && e.retryable;
        if (!retryable || n === retries) break;
        const backoff = Math.min(120_000, e.delayMs ?? 2000 * 2 ** (n - 1) + Math.random() * 1000);
        log(`[bench]   ${what}: ${e.message} -- retry ${n}/${retries - 1} in ${(backoff / 1000).toFixed(0)} s`);
        await sleep(backoff);
      }
    }
    throw new HttpError(`${what} failed after ${retries} attempt(s): ${lastErr?.message ?? lastErr}`, {
      status: lastErr?.status ?? 0,
      code: lastErr?.code ?? 'HTTP',
    });
  }

  function checkStatus(res, url, okStatuses) {
    if (okStatuses.includes(res.status)) return;
    const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
    const err = new HttpError(`HTTP ${res.status} ${res.statusText} for ${url}`, { status: res.status, retryable });
    const d = serverDelayMs(res);
    if (d !== null) err.delayMs = d + 1000;
    throw err;
  }

  /** fetch() with a stall timer: aborts if no progress for `stallMs`. Returns {res, controller, touch, done}. */
  async function open(url, headers, stallMs) {
    const controller = new AbortController();
    let timer;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const e = new Error(`no data for ${stallMs / 1000} s`);
        e.isStall = true;
        controller.abort(e);
      }, stallMs);
    };
    touch();
    const done = () => clearTimeout(timer);
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, ...headers }, redirect: 'follow', signal: controller.signal });
      return { res, controller, touch, done };
    } catch (e) {
      done();
      // Network errors (DNS, reset, TLS) are worth retrying.
      throw new HttpError(`${e?.cause?.code ?? e?.name ?? 'network error'}: ${e?.cause?.message ?? e?.message} (${url})`, { retryable: true });
    }
  }

  async function readBody(handle) {
    const chunks = [];
    let n = 0;
    try {
      for await (const chunk of handle.res.body) {
        handle.touch();
        chunks.push(chunk);
        n += chunk.length;
      }
    } catch (e) {
      throw new HttpError(`transfer interrupted: ${e?.message ?? e}`, { retryable: true });
    } finally {
      handle.done();
    }
    bytes += n;
    return Buffer.concat(chunks, n);
  }

  return {
    stats: () => ({ requests, bytes }),

    async getJson(url) {
      return withRetries(`GET ${url}`, async () => {
        const h = await open(url, { accept: 'application/json' }, 60_000);
        checkStatus(h.res, url, [200]);
        const body = await readBody(h);
        try {
          return JSON.parse(body.toString('utf8'));
        } catch {
          throw new HttpError(`invalid JSON from ${url}: ${body.toString('utf8').slice(0, 200)}`, { retryable: true });
        }
      });
    },

    /**
     * Bytes [start, end) via an HTTP Range request. Throws HttpError with code 'RANGE_UNSUPPORTED'
     * (not retried) if the server answers 200 with the whole file instead of 206.
     */
    async getRange(url, start, end) {
      const want = end - start;
      if (want <= 0) return new Uint8Array(0);
      return withRetries(`GET ${url} [${start}-${end - 1}]`, async () => {
        const h = await open(url, { range: `bytes=${start}-${end - 1}`, 'accept-encoding': 'identity' }, 120_000);
        if (h.res.status === 200) {
          h.controller.abort();
          h.done();
          throw new HttpError(`server ignored the Range header (HTTP 200) for ${url}`, { code: 'RANGE_UNSUPPORTED' });
        }
        checkStatus(h.res, url, [206]);
        const cr = h.res.headers.get('content-range') ?? '';
        if (cr && !cr.startsWith(`bytes ${start}-`)) {
          h.controller.abort();
          h.done();
          throw new HttpError(`unexpected Content-Range "${cr}" for bytes=${start}-${end - 1}`, { retryable: true });
        }
        const body = await readBody(h);
        if (body.length !== want) throw new HttpError(`short range read: got ${body.length} of ${want} bytes`, { retryable: true });
        return new Uint8Array(body.buffer, body.byteOffset, body.length);
      });
    },

    /** Stream `url` to `dest`, verifying size and md5 when known. Writes `dest.part` then renames. */
    async download(url, dest, { size = -1, md5 = null, label = url } = {}) {
      await mkdir(dirname(dest), { recursive: true });
      const part = `${dest}.part`;
      await withRetries(`download ${label}`, async () => {
        const h = await open(url, { 'accept-encoding': 'identity' }, 120_000);
        checkStatus(h.res, url, [200]);
        const hash = createHash('md5');
        const out = createWriteStream(part);
        let n = 0;
        let nextLog = Date.now() + 15_000;
        const t0 = Date.now();
        try {
          for await (const chunk of h.res.body) {
            h.touch();
            hash.update(chunk);
            n += chunk.length;
            if (!out.write(chunk)) await once(out, 'drain');
            if (Date.now() >= nextLog) {
              nextLog = Date.now() + 15_000;
              const rate = n / 1048576 / ((Date.now() - t0) / 1000);
              log(`[bench]   ${label}: ${(n / 1048576).toFixed(0)}${size > 0 ? ` / ${(size / 1048576).toFixed(0)}` : ''} MB (${rate.toFixed(1)} MB/s)`);
            }
          }
          out.end();
          await once(out, 'finish');
        } catch (e) {
          out.destroy();
          await rm(part, { force: true });
          throw new HttpError(`transfer interrupted after ${n} bytes: ${e?.message ?? e}`, { retryable: true });
        } finally {
          h.done();
        }
        bytes += n;
        if (size >= 0 && n !== size) {
          await rm(part, { force: true });
          throw new HttpError(`size mismatch for ${label}: got ${n} bytes, record says ${size}`, { retryable: true });
        }
        const got = hash.digest('hex');
        if (md5 && got !== md5) {
          await rm(part, { force: true });
          throw new HttpError(`md5 mismatch for ${label}: got ${got}, record says ${md5}`, { retryable: true });
        }
        log(`[bench]   ${label}: ${(n / 1048576).toFixed(1)} MB in ${((Date.now() - t0) / 1000).toFixed(0)} s, md5 ${md5 ? 'verified' : `${got} (record has none)`}`);
      });
      await rename(part, dest);
      return dest;
    },
  };
}
