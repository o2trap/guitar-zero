#!/usr/bin/env node
/**
 * Real-audio chord-recognition benchmark. Runs the app's analyser (src/analysis, default engine) on
 * open-licence datasets from Zenodo and reports MIREX-style WCSR per song and per dataset.
 * See docs/BENCHMARK.md.
 *
 *   node scripts/benchmark/run.mjs --dataset guitarset            # all 180 comping takes
 *   node scripts/benchmark/run.mjs --dataset aam --limit 20       # 20 of the seeded AAM subset
 *
 * Options (env fallback in brackets):
 *   --dataset guitarset|aam    [BENCH_DATASET]   required
 *   --limit N                  [BENCH_LIMIT]     songs (0 = all); default guitarset 0, aam 100
 *   --seed N                   [BENCH_SEED]      subset seed; default 1
 *   --jobs N                   [BENCH_JOBS]      parallel analysis workers; default min(4, CPUs)
 *   --cache-dir DIR            [BENCH_CACHE_DIR] default ~/.cache/guitar-zero-bench
 *   --out DIR                  [BENCH_OUT]       reports; default bench-results
 *   --gs-audio mic|mix                           GuitarSet audio; default mic
 *   --gs-chords performed|leadsheet              GuitarSet primary reference; default performed
 *   --plan                     print the cache key (and write it to $GITHUB_OUTPUT), then exit
 *   --prepare-only             fetch + convert data, skip analysis
 *   --offline                  use only the cache (record JSON, listings, files)
 *   --keep-wav                 keep decoded WAVs in <cache>/wav (pair them with the .lab files
 *                              written to <out>/<dataset>-labs for scripts/eval-chords.mjs)
 *   --verbose                  per-song log lines with all metrics
 *   --dump-features            [BENCH_DUMP_FEATURES=1] write <out>/<dataset>-features.json.gz: per-song
 *                              beats, frames, chroma, HMM logLik, decoded labels, references (see
 *                              features.ts; print-features.mjs puts it in the log, extract-features.mjs
 *                              decodes it). BENCH_DUMP_MAX_MB (14) caps the base64 size.
 * Env only: BENCH_MIN_MAJMIN (fail if duration-weighted majmin WCSR is below, e.g. 0.6 or 60),
 *   BENCH_ZENODO_API (default https://zenodo.org/api), BENCH_MIN_REQUEST_INTERVAL_MS (1000),
 *   BENCH_KEEP_ARCHIVE_MAX_MB (256), BENCH_FULL_DOWNLOAD_MAX_MB (2048), BENCH_SONG_TIMEOUT_S (900).
 *
 * Exit code: 0 ok; 1 on any error (download, layout, decode, analysis) or a failed
 * BENCH_MIN_MAJMIN gate. Accuracy alone never fails the run unless BENCH_MIN_MAJMIN is set.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createServer } from 'vite';
import { createHttp } from './net.mjs';
import { DATASETS, prepareAam, prepareGuitarSet } from './datasets.mjs';

const CACHE_SCHEMA = 'v1';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const GHA = !!process.env.GITHUB_ACTIONS;

// ------------------------------------------------------------------------------------------------
// CLI
// ------------------------------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, env, fallback) => {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const e = env ? process.env[env] : undefined;
  return e !== undefined && e !== '' ? e : fallback;
};
const intOption = (name, env, fallback) => {
  const raw = option(name, env, undefined);
  if (raw === undefined) return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 0) die(`${name} must be a non-negative integer (got "${raw}")`);
  return v;
};
const numEnv = (name, fallback) => {
  const v = Number(process.env[name]);
  return process.env[name] && Number.isFinite(v) && v >= 0 ? v : fallback;
};

function die(msg) {
  if (GHA) console.error(`::error::${msg.split('\n')[0]}`);
  console.error(`[bench] ERROR: ${msg}`);
  process.exit(1);
}

if (flag('--help') || flag('-h')) {
  const src = await readFile(fileURLToPath(import.meta.url), 'utf8');
  console.log(src.split('*/')[0].replace(/^#!.*\n\/\*\*?/, '').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const datasetId = option('--dataset', 'BENCH_DATASET', '');
const ds = DATASETS[datasetId];
if (!ds) die(`--dataset must be one of: ${Object.keys(DATASETS).join(', ')} (got "${datasetId}")`);

const opts = {
  limit: intOption('--limit', 'BENCH_LIMIT', ds.defaultLimit),
  seed: intOption('--seed', 'BENCH_SEED', 1),
  jobs: Math.max(1, intOption('--jobs', 'BENCH_JOBS', Math.min(4, availableParallelism()))),
  gsAudio: option('--gs-audio', null, 'mic'),
  gsChords: option('--gs-chords', null, 'performed'),
};
if (!['mic', 'mix'].includes(opts.gsAudio)) die('--gs-audio must be mic or mix');
if (!['performed', 'leadsheet'].includes(opts.gsChords)) die('--gs-chords must be performed or leadsheet');
const cacheRoot = resolve(option('--cache-dir', 'BENCH_CACHE_DIR', join(homedir(), '.cache', 'guitar-zero-bench')));
const cacheDir = join(cacheRoot, datasetId);
const outDir = resolve(root, option('--out', 'BENCH_OUT', 'bench-results'));
const apiBase = option(null, 'BENCH_ZENODO_API', 'https://zenodo.org/api').replace(/\/$/, '');
const policy = {
  keepArchiveMaxMB: numEnv('BENCH_KEEP_ARCHIVE_MAX_MB', 256),
  fullDownloadMaxMB: numEnv('BENCH_FULL_DOWNLOAD_MAX_MB', 2048),
  offline: flag('--offline'),
};
const songTimeoutMs = numEnv('BENCH_SONG_TIMEOUT_S', 900) * 1000;
const verbose = flag('--verbose');
const keepWav = flag('--keep-wav');
const dumpFeatures = flag('--dump-features') || process.env.BENCH_DUMP_FEATURES === '1';
const dumpMaxMB = numEnv('BENCH_DUMP_MAX_MB', 14);

const log = (m) => console.error(m);
const warnings = [];
const warn = (m) => {
  warnings.push(m);
  console.error(GHA ? `::warning::${m.split('\n')[0]}` : `[bench] WARNING: ${m}`);
};
const group = (title) => console.error(GHA ? `::group::${title}` : `[bench] --- ${title} ---`);
const endGroup = () => GHA && console.error('::endgroup::');

const t0 = Date.now();
let minMajmin;
let server;

try {
  server = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  const lib = await server.ssrLoadModule('/scripts/benchmark/index.ts');
  const metrics = await server.ssrLoadModule('/src/analysis/evalMetrics.ts');
  minMajmin = lib.parseThreshold(process.env.BENCH_MIN_MAJMIN);

  // ---- Zenodo record ---------------------------------------------------------------------------
  const http = createHttp({ minIntervalMs: numEnv('BENCH_MIN_REQUEST_INTERVAL_MS', 1000), log });
  const recordPath = join(cacheDir, `record-${ds.record}.json`);
  let recordJson;
  if (policy.offline) {
    if (!existsSync(recordPath)) throw new Error(`--offline: no cached record at ${recordPath}`);
    recordJson = JSON.parse(await readFile(recordPath, 'utf8'));
  } else {
    log(`[bench] ${ds.name}: fetching ${apiBase}/records/${ds.record}`);
    recordJson = await http.getJson(`${apiBase}/records/${ds.record}`);
    await mkdir(cacheDir, { recursive: true });
    await writeFile(recordPath, JSON.stringify(recordJson, null, 1));
  }
  let record = lib.parseZenodoRecord(recordJson, apiBase);
  if (record.declaredFileCount !== null && record.declaredFileCount > record.files.length) {
    // Large records may list only part of their files inline; the files endpoint has them all.
    log(`[bench] record lists ${record.files.length} of ${record.declaredFileCount} files inline; fetching the full file list`);
    const filesPath = join(cacheDir, `record-${ds.record}-files.json`);
    let filesJson;
    if (policy.offline) filesJson = JSON.parse(await readFile(filesPath, 'utf8'));
    else {
      filesJson = await http.getJson(`${apiBase}/records/${ds.record}/files`);
      await writeFile(filesPath, JSON.stringify(filesJson));
    }
    recordJson = { ...recordJson, files: filesJson };
    record = lib.parseZenodoRecord(recordJson, apiBase);
    if (record.files.length < (record.declaredFileCount ?? 0)) warn(`Zenodo files endpoint returned ${record.files.length} of ${record.declaredFileCount} files`);
  }
  if (record.id !== ds.record) warn(`asked for Zenodo record ${ds.record}, API returned ${record.id}`);
  const license = lib.assertLicense(record, ds.licenses);
  log(`[bench] "${record.title}" v${record.version ?? '?'} (record ${record.id}, doi ${record.doi ?? '?'}, published ${record.publicationDate ?? '?'})`);
  log(`[bench] licence: ${license}${record.licenseTitles.length ? ` (${record.licenseTitles.join('; ')})` : ''}`);
  log(`[bench] creators: ${record.creators.join('; ') || '?'}`);
  group(`Zenodo record ${record.id}: ${record.files.length} files`);
  log(lib.describeFiles(record));
  endGroup();

  // ---- Cache key (for actions/cache) -------------------------------------------------------------
  const selection = `limit=${opts.limit} seed=${opts.seed}${datasetId === 'guitarset' ? ` audio=${opts.gsAudio}` : ''}`;
  const fingerprint = createHash('sha256').update(`${lib.recordFingerprint(record)}\n${selection}`).digest('hex').slice(0, 16);
  const restorePrefix = `bench-${CACHE_SCHEMA}-${datasetId}-${record.id}-`;
  const cacheKey = `${restorePrefix}${fingerprint}`;
  if (flag('--plan')) {
    log(`[bench] cache key ${cacheKey} (${selection})`);
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `cache-key=${cacheKey}\nrestore-prefix=${restorePrefix}\ncache-path=${cacheDir}\n`);
    } else console.log(JSON.stringify({ cacheKey, restorePrefix, cachePath: cacheDir }));
    process.exit(0);
  }

  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  } catch {
    throw new Error('ffmpeg not found on PATH (Ubuntu: sudo apt-get install -y ffmpeg; macOS: brew install ffmpeg)');
  }

  // ---- Data ----------------------------------------------------------------------------------------
  const tPrep = Date.now();
  const ctx = { lib, metrics, http, record, opts, cacheDir, policy, log, warn, group, endGroup };
  const prepared = datasetId === 'guitarset' ? await prepareGuitarSet(ctx) : await prepareAam(ctx);
  const prepSeconds = (Date.now() - tPrep) / 1000;
  const net = http.stats();
  log(`[bench] data ready in ${lib.formatDuration(prepSeconds)} (${net.requests} HTTP requests, ${lib.formatBytes(net.bytes)} transferred)`);

  // .lab files for every reference (artifact; also handy with scripts/eval-chords.mjs).
  const labDir = join(outDir, `${datasetId}-labs`);
  await rm(labDir, { recursive: true, force: true });
  await mkdir(labDir, { recursive: true });
  for (const it of prepared.items) {
    it.vocab = lib.segmentsToVocab(it.references[it.primary]);
    for (const [name, segs] of Object.entries(it.references)) await writeFile(join(labDir, `${it.id}.ref-${name}.lab`), lib.segmentsToLab(segs));
    await writeFile(join(labDir, `${it.id}.ref-vocab.lab`), lib.segmentsToLab(it.vocab));
  }
  if (flag('--prepare-only')) {
    log(`[bench] --prepare-only: ${prepared.items.length} songs ready; .lab files in ${labDir}`);
    process.exit(0);
  }

  // ---- Analysis ------------------------------------------------------------------------------------
  const tAnalysis = Date.now();
  const { results, analysisVersion } = await analyseAll(prepared.items, opts.jobs, cacheDir, labDir, lib);
  for (const e of prepared.preErrors ?? []) results.push({ id: e.id, duration: 0, error: e.error });
  results.sort((a, b) => a.id.localeCompare(b.id));
  const analysisWall = (Date.now() - tAnalysis) / 1000;

  // Annotation vs audio length: a big mismatch means wrong time units or mismatched files.
  let mismatched = 0;
  for (const r of results) {
    if (r.error) continue;
    const it = prepared.items.find((i) => i.id === r.id);
    const ann = it?.annotationEnd ?? 0;
    if (ann > r.duration * 1.25 + 2 || ann < r.duration * 0.5) {
      mismatched++;
      (r.warnings ??= []).push(`annotation ends at ${ann.toFixed(1)} s but audio is ${r.duration.toFixed(1)} s`);
      warn(`${r.id}: annotation ends at ${ann.toFixed(1)} s but audio is ${r.duration.toFixed(1)} s`);
    }
  }
  const ok = results.filter((r) => !r.error);
  if (ok.length && mismatched > ok.length / 2) {
    results.push({ id: '(dataset)', duration: 0, error: `${mismatched}/${ok.length} annotations do not match their audio length: check time units / file pairing` });
  }

  // ---- Report --------------------------------------------------------------------------------------
  const summary = lib.summarize(results);
  const gate = lib.checkMinMajmin(summary, minMajmin);
  const sha = process.env.GITHUB_SHA ?? gitSha();
  const wall = (Date.now() - t0) / 1000;
  const md = lib.renderMarkdown(summary, results, {
    title: `Chord benchmark — ${prepared.title}`,
    datasetLine:
      `${ds.name}, Zenodo record ${record.id} (v${record.version ?? '?'}, doi ${record.doi ?? '?'}), licence ${license.toUpperCase()}, ` +
      `by ${record.creators.join('; ') || '?'}. Cite: ${ds.citation}. Used only by this CI benchmark; not shipped.`,
    analyserLine: `analyser ANALYSIS_VERSION ${analysisVersion} (default engine)${sha ? `, commit ${sha.slice(0, 7)}` : ''}`,
    primaryReference: prepared.primaryLabel,
    wallSeconds: wall,
    downloadSeconds: prepSeconds,
    jobs: Math.max(1, Math.min(opts.jobs, prepared.items.length)),
    gate,
    warnings,
    extraNotes: prepared.notes,
  });
  await mkdir(outDir, { recursive: true });
  const report = {
    schema: 1,
    dataset: datasetId,
    generatedAt: new Date().toISOString(),
    commit: sha,
    analysisVersion,
    node: process.version,
    options: { ...opts, minMajmin },
    record: { id: record.id, title: record.title, version: record.version, doi: record.doi, license, creators: record.creators },
    data: prepared.info,
    timings: { wallSeconds: wall, prepareSeconds: prepSeconds, analysisWallSeconds: analysisWall, http: net },
    summary,
    gate,
    warnings,
    songs: results.map(({ estimate: _estimate, features: _features, ...r }) => r),
  };
  if (dumpFeatures) {
    await writeFeatureDump(lib, results, {
      dataset: datasetId,
      record: report.record,
      citation: ds.citation,
      attribution: `${ds.name} (Zenodo record ${record.id}, doi ${record.doi ?? '?'}) by ${record.creators.join('; ') || '?'}, licensed ${license.toUpperCase()}. Cite: ${ds.citation}. Derived features for analyser evaluation only; not shipped.`,
      license,
      analysisVersion,
      commit: sha,
      generatedAt: report.generatedAt,
      options: report.options,
    });
  }
  await writeFile(join(outDir, `${datasetId}.json`), JSON.stringify(report, null, 1));
  await writeFile(join(outDir, `${datasetId}.md`), md);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  console.log(md);
  log(`[bench] wrote ${join(outDir, `${datasetId}.json`)} and .md`);

  const errors = results.filter((r) => r.error);
  if (errors.length) {
    for (const e of errors.slice(0, 10)) console.error(GHA ? `::error::${e.id}: ${e.error.split('\n')[0]}` : `[bench] ERROR ${e.id}: ${e.error}`);
    die(`${errors.length} song(s) failed (see above and the JSON report)`);
  }
  if (!gate.ok) die(gate.message);
  log(`[bench] done in ${lib.formatDuration(wall)}`);
  await server.close();
  process.exit(0);
} catch (e) {
  const msg = e?.stack ?? String(e);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Chord benchmark — ${ds.name}: FAILED\n\n\`\`\`\n${String(e?.message ?? e).slice(0, 6000)}\n\`\`\`\n\n`).catch(() => {});
  }
  await server?.close().catch(() => {});
  die(msg);
}

// ------------------------------------------------------------------------------------------------

/**
 * Gzip all songs' compact features into <out>/<dataset>-features.json.gz (printed to the log by
 * print-features.mjs). Drops songs from the end if the base64 would exceed BENCH_DUMP_MAX_MB.
 */
async function writeFeatureDump(lib, results, header) {
  const { gzipSync } = await import('node:zlib');
  const songs = results.filter((r) => r.features).map((r) => r.features);
  // One vocabulary for the document (the analyser's N + 12 roots x {maj, min, 7, maj7, m7}); songs that differ keep their own.
  const vocab = songs[0]?.vocab ?? [];
  for (const s of songs) if (s.vocab && s.vocab.length === vocab.length && s.vocab.every((v, i) => v === vocab[i])) delete s.vocab;
  let keep = songs.length;
  let gz;
  for (;;) {
    const doc = { format: lib.FEATURES_FORMAT, ...header, encoding: lib.FEATURE_ENCODING, llStep: lib.LL_STEP, vocab, songCount: songs.length, songsIncluded: keep, songs: songs.slice(0, keep) };
    gz = gzipSync(JSON.stringify(doc), { level: 9 });
    const b64MB = (Math.ceil(gz.length / 3) * 4) / 1048576;
    if (b64MB <= dumpMaxMB || keep <= 1) break;
    keep = Math.max(1, Math.floor(keep * (dumpMaxMB / b64MB) * 0.97));
    warn(`feature dump too large (${b64MB.toFixed(1)} MB base64); keeping the first ${keep} of ${songs.length} songs (BENCH_DUMP_MAX_MB=${dumpMaxMB})`);
  }
  const path = join(outDir, `${header.dataset}-features.json.gz`);
  await writeFile(path, gz);
  log(`[bench] feature dump: ${keep} songs, ${lib.formatBytes(gz.length)} gzip, ${lib.formatBytes(Math.ceil(gz.length / 3) * 4)} base64 -> ${path}`);
}

function gitSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** Analyse all items on a pool of worker threads; a crashed or stuck worker fails only its song. */
async function analyseAll(items, jobs, cacheDir, labDir, lib) {
  const queue = items.map((it) => ({
    id: it.id,
    audioPath: it.audioPath,
    references: it.references,
    primary: it.primary,
    vocab: it.vocab,
    wavPath: join(cacheDir, 'wav', `${it.id}.wav`),
    keepWav,
    meta: it.meta,
    dumpFeatures,
  }));
  const total = queue.length;
  const results = [];
  let analysisVersion = null;
  let respawns = 0;
  const n = Math.min(jobs, Math.max(1, total));
  log(`[bench] analysing ${total} songs on ${n} worker thread(s)`);

  await new Promise((resolveAll, rejectAll) => {
    let active = 0;
    const finish = (r) => {
      results.push(r);
      const done = results.length;
      if (r.error) log(`[bench] ${String(done).padStart(4)}/${total} ${r.id}: ERROR ${r.error.split('\n')[0]}`);
      else {
        const w = r.wcsr;
        const extra = verbose ? ` root ${lib.pct(w.root)} 7ths ${lib.pct(w.sevenths)} vocab ${lib.pct(r.wcsrVocab.majmin)} est/ref ${r.nEst}/${r.nRef}` : '';
        log(`[bench] ${String(done).padStart(4)}/${total} ${r.id.padEnd(28)} majmin ${lib.pct(w.majmin).padStart(6)}${extra}  (${r.duration.toFixed(0)} s audio, ${(r.analysisMs / 1000).toFixed(1)} s)`);
        writeFile(join(labDir, `${r.id}.est.lab`), lib.segmentsToLab(r.estimate)).catch(() => {});
      }
    };
    const spawn = () => {
      active++;
      const w = new Worker(join(here, 'worker.mjs'), { workerData: { root } });
      let current = null;
      let timer = null;
      let ended = false;
      const next = () => {
        clearTimeout(timer);
        current = queue.shift() ?? null;
        if (!current) {
          ended = true;
          w.terminate();
          return;
        }
        timer = setTimeout(() => {
          finish({ id: current.id, duration: 0, error: `analysis timed out after ${songTimeoutMs / 1000} s (BENCH_SONG_TIMEOUT_S)` });
          current = null;
          w.terminate();
        }, songTimeoutMs);
        w.postMessage({ type: 'task', task: current });
      };
      w.on('message', (m) => {
        if (m.type === 'ready') {
          analysisVersion ??= m.analysisVersion;
          next();
        } else if (m.type === 'result') {
          if (current && m.result.id === current.id) finish(m.result);
          current = null;
          next();
        } else if (m.type === 'fatal') {
          ended = true;
          w.terminate();
          rejectAll(new Error(`analysis worker failed to start:\n${m.error}`));
        }
      });
      w.on('error', (e) => {
        if (current) finish({ id: current.id, duration: 0, error: `worker crashed: ${e?.stack ?? e}` });
        current = null;
      });
      w.on('exit', () => {
        clearTimeout(timer);
        active--;
        if (current) {
          finish({ id: current.id, duration: 0, error: 'worker exited unexpectedly (out of memory?)' });
          current = null;
        }
        if (!ended && queue.length) {
          if (++respawns > 2 * n + 5) return rejectAll(new Error('analysis workers keep crashing; giving up'));
          spawn();
        }
        if (!active && !queue.length) resolveAll();
      });
    };
    if (!total) return resolveAll();
    for (let i = 0; i < n; i++) spawn();
  });
  return { results, analysisVersion };
}
