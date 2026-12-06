/**
 * Access to one Zenodo file that is an archive (zip, tar, tar.gz) or a loose file, with a cache:
 *
 *   <cache>/archives/<key>                 small archives (<= keepArchiveMaxMB), md5-verified, kept
 *   <cache>/listings/<key>.<md5>.json      member list (so warm runs never touch the archive)
 *   <cache>/files/<key minus ext>/<path>   extracted members (zip: CRC-32 verified)
 *
 * Larger archives are either downloaded to a temp dir (md5-verified, deleted afterwards) when they
 * are <= fullDownloadMaxMB, or read in place with HTTP Range requests (zip only). If the server
 * ignores Range, it falls back to a full download when the size allows, else fails with a message.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

const run = promisify(execFile);
const MB = 1048576;
/** Download the whole archive instead of Range reads when we need more than this share of it. */
const FULL_DOWNLOAD_SHARE = 0.35;
/** Zips up to this size are simply downloaded (and kept) instead of being read with Range requests. */
const LIST_DOWNLOAD_MAX_MB = 8;

export function archiveKind(key) {
  if (/\.zip$/i.test(key)) return 'zip';
  if (/\.(tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$/i.test(key)) return 'tar';
  if (/\.(7z|rar|gz|bz2|xz)$/i.test(key)) return 'unsupported';
  return 'file';
}

/** Make an archive member path safe to use under a cache folder. */
export function safeRelative(p) {
  const parts = p.split(/[\\/]+/).filter((s) => s && s !== '.' && s !== '..');
  if (!parts.length) throw new Error(`unsafe archive path "${p}"`);
  return parts.join('/');
}

/** rename(), falling back to copy + delete across filesystems (temp dir vs cache dir). */
export async function moveFile(src, dest) {
  try {
    await rename(src, dest);
  } catch (e) {
    if (e?.code !== 'EXDEV') throw e;
    await copyFile(src, `${dest}.part`);
    await rename(`${dest}.part`, dest);
    await rm(src, { force: true });
  }
}

const stripExt = (key) => key.replace(/\.(zip|tar|tar\.gz|tgz|tar\.bz2|tar\.xz)$/i, '');

function localReader(handle) {
  return async (start, end) => {
    const buf = Buffer.alloc(end - start);
    let off = 0;
    while (off < buf.length) {
      const { bytesRead } = await handle.read(buf, off, buf.length - off, start + off);
      if (!bytesRead) throw new Error(`unexpected end of file at ${start + off}`);
      off += bytesRead;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
  };
}

export class ArchiveSource {
  /**
   * @param {object} o
   * @param {{key: string, size: number, md5: string|null, url: string}} o.file Zenodo file
   * @param {string} o.cacheDir dataset cache dir
   * @param {ReturnType<import('./net.mjs').createHttp>} o.http
   * @param {any} o.lib scripts/benchmark/index.ts module
   * @param {(m: string) => void} o.log
   * @param {{ keepArchiveMaxMB: number, fullDownloadMaxMB: number, offline: boolean }} o.policy
   */
  constructor({ file, cacheDir, http, lib, log, policy }) {
    Object.assign(this, { file, cacheDir, http, lib, log, policy });
    this.kind = archiveKind(file.key);
    this.localPath = null;
    this.tempDir = null;
    this.mode = null; // 'local' | 'remote'
  }

  get filesDir() {
    return join(this.cacheDir, 'files', safeRelative(stripExt(this.file.key)));
  }

  pathFor(member) {
    return this.kind === 'file' ? join(this.cacheDir, 'files', safeRelative(this.file.key)) : join(this.filesDir, safeRelative(member));
  }

  get listingPath() {
    return join(this.cacheDir, 'listings', `${safeRelative(this.file.key).replace(/\//g, '_')}.${this.file.md5 ?? this.file.size}.json`);
  }

  async downloadTo(dest) {
    if (this.policy.offline) throw new Error(`--offline: ${this.file.key} is not in the cache (${dest})`);
    this.log(`[bench] downloading ${this.file.key} (${this.lib.formatBytes(this.file.size)}) -> ${dest}`);
    await this.http.download(this.file.url, dest, { size: this.file.size, md5: this.file.md5, label: this.file.key });
  }

  /**
   * Make the archive readable: cached copy, full download, or remote Range access.
   * Zips are listed and read with Range requests so only the members we need are fetched; the
   * whole archive is downloaded only when it is tiny (<= LIST_DOWNLOAD_MAX_MB), when the caller
   * needs a large share of it (`preferFull`), or when the server ignores Range. Downloads up to
   * keepArchiveMaxMB stay in the cache; bigger ones go to a temp dir and are deleted on close().
   */
  async ensureOpen({ preferFull = false } = {}) {
    if (this.mode === 'local') return;
    const sizeMB = this.file.size / MB;
    const kept = join(this.cacheDir, 'archives', safeRelative(this.file.key));
    if (existsSync(kept)) {
      this.localPath = kept;
      this.mode = 'local';
      return;
    }
    if (this.kind === 'unsupported') throw new Error(`${this.file.key}: archive format not supported by the benchmark (zip, tar, tar.gz only)`);
    const full = async () => {
      if (sizeMB <= this.policy.keepArchiveMaxMB) {
        await this.downloadTo(kept);
        this.localPath = kept;
        this.mode = 'local';
        return;
      }
      if (sizeMB > this.policy.fullDownloadMaxMB) {
        throw new Error(
          `${this.file.key} is ${this.lib.formatBytes(this.file.size)}, above BENCH_FULL_DOWNLOAD_MAX_MB=${this.policy.fullDownloadMaxMB}, ` +
            `and ${this.kind === 'zip' ? 'the server does not allow Range requests' : 'only zip archives can be read with Range requests'}. ` +
            'Raise BENCH_FULL_DOWNLOAD_MAX_MB if the runner has the disk space.',
        );
      }
      this.tempDir = await mkdtemp(join(tmpdir(), 'gz-bench-'));
      this.localPath = join(this.tempDir, safeRelative(this.file.key).replace(/\//g, '_'));
      await this.downloadTo(this.localPath);
      this.mode = 'local';
    };
    if (this.kind !== 'zip' || sizeMB <= LIST_DOWNLOAD_MAX_MB) return full();
    if (preferFull && sizeMB <= this.policy.fullDownloadMaxMB) return full();
    if (this.mode === 'remote') return;
    if (this.policy.offline) throw new Error(`--offline: ${this.file.key} is needed but not cached`);
    try {
      this.log(`[bench] ${this.file.key} (${this.lib.formatBytes(this.file.size)}): reading with HTTP Range requests`);
      await this.http.getRange(this.file.url, this.file.size - 22, this.file.size);
      this.mode = 'remote';
    } catch (e) {
      if (e?.code !== 'RANGE_UNSUPPORTED') throw e;
      this.log(`[bench] ${this.file.key}: server does not support Range requests; falling back to a full download`);
      await full();
    }
  }

  async reader(openOpts) {
    await this.ensureOpen(openOpts);
    if (this.mode === 'remote') return { read: (s, e) => this.http.getRange(this.file.url, s, e), close: async () => {} };
    const handle = await open(this.localPath, 'r');
    return { read: localReader(handle), close: () => handle.close() };
  }

  /** Member paths (files only). Loose files list themselves. Cached per file checksum. */
  async list() {
    if (this.kind === 'file') return [this.file.key];
    if (existsSync(this.listingPath)) {
      const cached = JSON.parse(await readFile(this.listingPath, 'utf8'));
      return this.kind === 'zip' ? cached.map((e) => e.name) : cached;
    }
    let listing;
    if (this.kind === 'zip') {
      const r = await this.reader();
      try {
        listing = (await this.lib.listZip(r.read, this.file.size)).filter((e) => !e.name.endsWith('/'));
      } finally {
        await r.close();
      }
    } else {
      await this.ensureOpen();
      const { stdout } = await run('tar', ['-tf', this.localPath], { maxBuffer: 256 * MB });
      listing = stdout.split('\n').map((l) => l.trim()).filter((l) => l && !l.endsWith('/'));
    }
    await mkdir(dirname(this.listingPath), { recursive: true });
    await writeFile(this.listingPath, JSON.stringify(listing));
    this.log(`[bench] ${this.file.key}: ${listing.length} members`);
    return this.kind === 'zip' ? listing.map((e) => e.name) : listing;
  }

  /** Ensure the given members exist in the cache; returns member -> local path. */
  async extract(members) {
    const out = new Map(members.map((m) => [m, this.pathFor(m)]));
    const missing = members.filter((m) => !existsSync(out.get(m)));
    if (!missing.length) return out;
    if (this.kind === 'file') {
      await this.downloadTo(out.get(this.file.key));
      return out;
    }
    this.log(`[bench] ${this.file.key}: extracting ${missing.length} member(s) (${members.length - missing.length} already cached)`);
    if (this.kind === 'zip') {
      const listing = JSON.parse(await readFile(this.listingPath, 'utf8'));
      const byName = new Map(listing.map((e) => [e.name, e]));
      const entries = missing.map((m) => {
        const e = byName.get(m);
        if (!e) throw new Error(`${this.file.key}: member ${m} not in archive listing`);
        return e;
      });
      const needed = entries.reduce((n, e) => n + e.compressedSize, 0);
      const preferFull = needed > FULL_DOWNLOAD_SHARE * this.file.size;
      const r = await this.reader({ preferFull });
      let done = 0;
      try {
        await this.lib.extractEntries(
          r.read,
          this.file.size,
          entries,
          (d) => inflateRawSync(d),
          async (e, data) => {
            const dest = out.get(e.name);
            await mkdir(dirname(dest), { recursive: true });
            await writeFile(`${dest}.part`, data);
            await rename(`${dest}.part`, dest);
            done++;
          },
          {
            // Requests are throttled (~1/s), so reading a few MB of unneeded bytes beats another request.
            maxGap: 8 * MB,
            onGroup: (g, i, n) => {
              if (this.mode === 'remote' && (i % 10 === 0 || i === n - 1)) {
                this.log(`[bench]   ${this.file.key}: range request ${i + 1}/${n} (${g.entries.length} member(s), ${this.lib.formatBytes(g.end - g.start)}), ${done}/${missing.length} extracted`);
              }
            },
          },
        );
      } finally {
        await r.close();
      }
    } else {
      await this.ensureOpen();
      const tmp = await mkdtemp(join(tmpdir(), 'gz-tar-'));
      try {
        const listFile = join(tmp, '.members');
        await writeFile(listFile, missing.join('\n') + '\n');
        await run('tar', ['-xf', this.localPath, '-C', tmp, '-T', listFile], { maxBuffer: 64 * MB });
        for (const m of missing) {
          const dest = out.get(m);
          await mkdir(dirname(dest), { recursive: true });
          await moveFile(join(tmp, m), dest);
        }
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
    return out;
  }

  /** Delete temporary full downloads (kept small archives stay in the cache). */
  async close() {
    if (this.tempDir) await rm(this.tempDir, { recursive: true, force: true });
    this.tempDir = null;
    this.mode = null;
    this.localPath = null;
  }
}
