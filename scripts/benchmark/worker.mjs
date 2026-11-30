/**
 * Benchmark analysis worker (worker_threads). Loads the app's analyser through Vite's SSR loader,
 * exactly like scripts/eval-chords.mjs, then for each task: ffmpeg -> 44.1 kHz mono 16-bit WAV ->
 * analyzeRaw (default engine) -> WCSR against every reference.
 *
 * Messages in:  { type: 'task', task: { id, audioPath, references, primary, vocab, wavPath, keepWav } }
 * Messages out: { type: 'ready', analysisVersion } | { type: 'result', result } | { type: 'fatal', error }
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'vite';

const run = promisify(execFile);
const { root } = workerData;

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
  const analyzer = await server.ssrLoadModule('/src/analysis/essentiaAnalyzer.ts');
  const metrics = await server.ssrLoadModule('/src/analysis/evalMetrics.ts');
  const wav = await server.ssrLoadModule('/src/analysis/wav.ts');
  const features = await server.ssrLoadModule('/scripts/benchmark/features.ts');
  const require = createRequire(import.meta.url);
  const pkg = require('essentia.js');
  const essentia = new pkg.Essentia(pkg.EssentiaWASM);
  const wasm = pkg.EssentiaWASM;

  async function decode(audioPath, wavPath) {
    await mkdir(dirname(wavPath), { recursive: true });
    try {
      await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', audioPath, '-vn', '-ac', '1', '-ar', String(analyzer.ANALYSIS_SAMPLE_RATE), '-c:a', 'pcm_s16le', '-f', 'wav', wavPath], {
        maxBuffer: 16 << 20,
      });
    } catch (e) {
      throw new Error(`ffmpeg failed on ${audioPath}: ${(e.stderr || e.message || '').toString().trim().slice(0, 500)}`);
    }
    return wav.decodeWav(new Uint8Array(await readFile(wavPath)));
  }

  async function handle(task) {
    const t0 = performance.now();
    const dec = await decode(task.audioPath, task.wavPath);
    if (!task.keepWav) await rm(task.wavPath, { force: true });
    const decodeMs = performance.now() - t0;
    const duration = dec.samples.length / dec.sampleRate;
    if (duration < 1) throw new Error(`decoded audio is only ${duration.toFixed(2)} s long`);
    const t1 = performance.now();
    // includeScores/includeFeatures only add outputs; the decoded chords are identical.
    const dump = !!task.dumpFeatures;
    const raw = analyzer.analyzeRaw(essentia, wasm, dec.samples, dec.sampleRate, undefined, dump ? { includeScores: true, includeFeatures: true } : {});
    const analysisMs = performance.now() - t1;
    const est = metrics.eventsToSegments(raw.chords);
    const wcsr = metrics.wcsr(task.references[task.primary], est);
    const extra = {};
    for (const [name, ref] of Object.entries(task.references)) if (name !== task.primary) extra[name] = metrics.wcsr(ref, est);
    return {
      id: task.id,
      duration,
      wcsr,
      wcsrVocab: metrics.wcsr(task.vocab, est),
      extra: Object.keys(extra).length ? extra : undefined,
      analysisMs,
      decodeMs,
      nEst: est.filter((s) => s.label !== 'N').length,
      nRef: task.references[task.primary].filter((s) => s.label !== 'N').length,
      estimate: est,
      tempo: raw.beat?.bpm,
      features: dump
        ? features.compactSong(
            { id: task.id, meta: task.meta, duration, beat: raw.beat, scores: raw.scores, chords: raw.chords, references: task.references, wcsr },
          )
        : undefined,
    };
  }

  parentPort.on('message', async (msg) => {
    if (msg?.type !== 'task') return;
    try {
      parentPort.postMessage({ type: 'result', result: await handle(msg.task) });
    } catch (e) {
      parentPort.postMessage({ type: 'result', result: { id: msg.task.id, duration: 0, error: e?.stack ?? String(e) } });
    }
  });
  parentPort.postMessage({ type: 'ready', analysisVersion: analyzer.ANALYSIS_VERSION });
} catch (e) {
  parentPort.postMessage({ type: 'fatal', error: e?.stack ?? String(e) });
  await server?.close();
}
