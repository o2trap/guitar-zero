#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Stem-separation smoke test with the REAL model (CI: .github/workflows/stems-smoke.yml).
 *
 * Runs the same pre/post-processing the browser Worker uses (src/stems/pipeline.ts, ortRunner.ts,
 * backing.ts, loaded through Vite's SSR module loader) on onnxruntime-node, over a synthetic
 * ~20 s song with a KNOWN guitar part (src/mic/guitarSynth.ts) on top of a guitar-less band
 * (src/analysis/evalSynth.ts: piano, bass, drums, vocal). Reports:
 *   - output shapes (the ORT runner throws on anything but float32 [1, 6, 2, 343980]),
 *   - guitar stem vs true guitar: energy-envelope correlation and SDR,
 *   - guitar leakage in the backing (projection of the backing on the true guitar, dB re. mix),
 *   - backing SDR vs the true backing, runtime.
 * With --wasm it also runs the first segment through onnxruntime-web's single-threaded WASM build
 * (the browser fallback path) and reports its speed and its max difference to the native result.
 *
 * Fails (exit 1) when the guitar is attenuated by less than --min-atten dB (default 6) in the
 * backing, or when the guitar stem does not follow the true guitar (envelope correlation < 0.5).
 *
 * Usage: node scripts/stems/smoke.mjs model.onnx [--seconds 20] [--wasm] [--out dir] [--min-atten 6]
 * Needs onnxruntime-node (CI: `npm i --no-save onnxruntime-node@<version>`).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
const option = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const wantWasm = flag('--wasm');
const seconds = Number(option('--seconds', '20'));
const outDir = option('--out', null);
const minAtten = Number(option('--min-atten', '6'));
const modelPath = argv[0] ?? process.env.STEMS_MODEL;
if (!modelPath) {
  console.error('usage: node scripts/stems/smoke.mjs model.onnx [--seconds 20] [--wasm] [--out dir]');
  process.exit(2);
}

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

const db = (x) => 10 * Math.log10(Math.max(x, 1e-20));
const fmt = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : String(x));

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
function energy(a) {
  return dot(a, a);
}
function diffEnergy(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}
/** Frame RMS envelope (46 ms frames, 23 ms hop). */
function envelope(x, frame = 2048, hop = 1024) {
  const out = [];
  for (let s = 0; s + frame <= x.length; s += hop) {
    let e = 0;
    for (let i = s; i < s + frame; i++) e += x[i] * x[i];
    out.push(Math.sqrt(e / frame));
  }
  return out;
}
function pearson(a, b) {
  const n = Math.min(a.length, b.length);
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const dbb = b[i] - mb;
    sab += da * dbb;
    saa += da * da;
    sbb += dbb * dbb;
  }
  return sab / Math.sqrt(saa * sbb + 1e-30);
}

function stereoWav(left, right, sr) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  const q = (x) => Math.max(-32768, Math.min(32767, Math.round(x * 32767)));
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(q(left[i]), 44 + 4 * i);
    buf.writeInt16LE(q(right[i]), 46 + 4 * i);
  }
  return buf;
}

let failed = false;
try {
  const pipeline = await server.ssrLoadModule('/src/stems/pipeline.ts');
  const ortRunner = await server.ssrLoadModule('/src/stems/ortRunner.ts');
  const types = await server.ssrLoadModule('/src/stems/types.ts');
  const backingMod = await server.ssrLoadModule('/src/stems/backing.ts');
  const evalSynth = await server.ssrLoadModule('/src/analysis/evalSynth.ts');
  const guitarSynth = await server.ssrLoadModule('/src/mic/guitarSynth.ts');
  const sr = types.MODEL_SAMPLE_RATE;

  /* ---- Synthetic song: guitar-less band + known strummed guitar ---- */
  const spec = evalSynth.EVAL_SONGS.find((s) => s.id === 'pop-I-V-vi-IV-G');
  const song = evalSynth.renderEvalCase({ id: 'stems-smoke', spec, variant: { detuneCents: 0, seed: 1 } }, sr);
  const n = Math.min(song.samples.length, Math.round(seconds * sr));
  const band = song.samples.subarray(0, n);
  const beat = 60 / song.bpm;
  const events = [];
  for (const seg of song.truth) {
    if (seg.label === 'N') continue;
    const chord = seg.label.split('/')[0];
    for (let t = seg.start, k = 0; t < seg.end - 1e-3 && t < seconds; t += beat / 2, k++) {
      const down = k % 2 === 0;
      events.push({ time: t, chord, direction: down ? 'down' : 'up', velocity: down ? 0.6 : 0.4, strings: down ? undefined : 4 });
    }
  }
  const gtrMono = guitarSynth.renderStrums(events, sr, { duration: n / sr, seed: 5 }).subarray(0, n);
  const rms = (x) => Math.sqrt(energy(x) / x.length);
  const gGain = (0.8 * rms(band)) / Math.max(rms(gtrMono), 1e-9);
  const pan = { l: 0.85, r: 0.5 };
  const g = { left: new Float32Array(n), right: new Float32Array(n) };
  const b = { left: new Float32Array(n), right: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    g.left[i] = gtrMono[i] * gGain * pan.l;
    g.right[i] = gtrMono[i] * gGain * pan.r;
    b.left[i] = band[i];
    b.right[i] = band[i];
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(g.left[i] + b.left[i]), Math.abs(g.right[i] + b.right[i]));
  const norm = 0.9 / peak;
  for (const x of [g.left, g.right, b.left, b.right]) for (let i = 0; i < n; i++) x[i] *= norm;
  const mix = { left: new Float32Array(n), right: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    mix.left[i] = g.left[i] + b.left[i];
    mix.right[i] = g.right[i] + b.right[i];
  }
  console.log(`synthetic song: ${(n / sr).toFixed(1)} s, ${events.length} strums, guitar/band energy ${fmt(db((energy(g.left) + energy(g.right)) / (energy(b.left) + energy(b.right))))} dB`);

  /* ---- Separation (native ORT) ---- */
  const ort = await import('onnxruntime-node');
  let t0 = performance.now();
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  console.log(`session: ${((performance.now() - t0) / 1000).toFixed(1)} s; inputs ${JSON.stringify(session.inputMetadata ?? session.inputNames)}; outputs ${JSON.stringify(session.outputMetadata ?? session.outputNames)}`);
  const runner = ortRunner.makeOrtRunner(ort, session);
  let firstIn = null;
  let firstOut = null;
  const segTimes = [];
  const timed = async (m) => {
    const ts = performance.now();
    if (!firstIn) firstIn = m.slice();
    const y = await runner(m);
    if (!firstOut) firstOut = y.slice();
    segTimes.push((performance.now() - ts) / 1000);
    return y;
  };
  t0 = performance.now();
  const stems = await pipeline.runSeparation(mix.left, mix.right, timed, pipeline.ALL_STEMS_OUTPUTS, {
    onProgress: (p) => console.log(`  segment ${p.done}/${p.total}  eta ${p.etaSec.toFixed(1)} s`),
  });
  const sepSec = (performance.now() - t0) / 1000;
  for (const name of types.STEM_NAMES) {
    const s = stems[name];
    if (s.left.length !== n || s.right.length !== n) throw new Error(`stem ${name} has length ${s.left.length}, expected ${n}`);
  }
  console.log(`separation: ${fmt(sepSec)} s for ${(n / sr).toFixed(1)} s of audio (${segTimes.length} segments, ${fmt(sepSec / segTimes.length)} s/segment, RTF ${fmt(sepSec / (n / sr), 3)}) on native CPU`);

  /* ---- Metrics ---- */
  const backing = backingMod.makeBacking(stems);
  const report = {};
  const eG = energy(g.left) + energy(g.right);
  const eB = energy(b.left) + energy(b.right);
  // Projection of the estimated backing on the true guitar: 1 = guitar fully present (as in the mix).
  const alpha = (dot(backing.left, g.left) + dot(backing.right, g.right)) / eG;
  const alphaMix = (dot(mix.left, g.left) + dot(mix.right, g.right)) / eG;
  report.leakDb = 20 * Math.log10(Math.max(Math.abs(alpha), 1e-10));
  report.mixLeakDb = 20 * Math.log10(Math.abs(alphaMix));
  report.backingErrorReGuitarDb = db((diffEnergy(backing.left, b.left) + diffEnergy(backing.right, b.right)) / eG);
  report.backingSdrDb = db(eB / (diffEnergy(backing.left, b.left) + diffEnergy(backing.right, b.right)));
  report.guitarSdrDb = db(eG / (diffEnergy(stems.guitar.left, g.left) + diffEnergy(stems.guitar.right, g.right)));
  const gEnvTrue = envelope(g.left.map((v, i) => v + g.right[i]));
  const gEnvEst = envelope(stems.guitar.left.map((v, i) => v + stems.guitar.right[i]));
  report.guitarEnvelopeCorr = pearson(gEnvTrue, gEnvEst);
  // The guitar energy that ends up in the guitar stem vs in the backing (envelope-based, phase-blind).
  report.guitarStemEnergyReTrueDb = db((energy(stems.guitar.left) + energy(stems.guitar.right)) / eG);
  const allSum = { left: new Float32Array(n), right: new Float32Array(n) };
  for (const name of types.STEM_NAMES) {
    for (let i = 0; i < n; i++) {
      allSum.left[i] += stems[name].left[i];
      allSum.right[i] += stems[name].right[i];
    }
  }
  report.sumOfStemsSdrDb = db((energy(mix.left) + energy(mix.right)) / (diffEnergy(allSum.left, mix.left) + diffEnergy(allSum.right, mix.right)));
  const stemEnergy = {};
  for (const name of types.STEM_NAMES) stemEnergy[name] = fmt(db((energy(stems[name].left) + energy(stems[name].right)) / (energy(mix.left) + energy(mix.right))), 1);

  console.log('\n== Results');
  console.log(`stem energy re mix (dB): ${JSON.stringify(stemEnergy)}`);
  console.log(`guitar stem vs true guitar: envelope correlation ${fmt(report.guitarEnvelopeCorr, 3)}, SDR ${fmt(report.guitarSdrDb)} dB, energy ${fmt(report.guitarStemEnergyReTrueDb)} dB re true`);
  console.log(`guitar leakage in backing: ${fmt(report.leakDb)} dB (projection; the mix itself: ${fmt(report.mixLeakDb)} dB) -> attenuated by ${fmt(-report.leakDb)} dB`);
  console.log(`backing error energy re guitar energy: ${fmt(report.backingErrorReGuitarDb)} dB; backing SDR vs true backing: ${fmt(report.backingSdrDb)} dB`);
  console.log(`sum of all stems vs mix: SDR ${fmt(report.sumOfStemsSdrDb)} dB`);

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, 'mix.wav'), stereoWav(mix.left, mix.right, sr));
    writeFileSync(resolve(outDir, 'true-guitar.wav'), stereoWav(g.left, g.right, sr));
    writeFileSync(resolve(outDir, 'est-guitar.wav'), stereoWav(stems.guitar.left, stems.guitar.right, sr));
    writeFileSync(resolve(outDir, 'est-backing.wav'), stereoWav(backing.left, backing.right, sr));
    writeFileSync(resolve(outDir, 'report.json'), JSON.stringify({ ...report, stemEnergy, sepSec, segTimes, seconds: n / sr }, null, 2));
  }

  /* ---- Browser fallback path: onnxruntime-web, single-threaded WASM ---- */
  if (wantWasm) {
    const ortWeb = await import('onnxruntime-web');
    ortWeb.env.wasm.numThreads = 1;
    t0 = performance.now();
    const ws = await ortWeb.InferenceSession.create(new Uint8Array(readFileSync(modelPath)), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    const createSec = (performance.now() - t0) / 1000;
    const wr = ortRunner.makeOrtRunner(ortWeb, ws);
    t0 = performance.now();
    const y = await wr(firstIn);
    const wasmSec = (performance.now() - t0) / 1000;
    let maxDiff = 0;
    let maxRef = 0;
    for (let i = 0; i < y.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(y[i] - firstOut[i]));
      maxRef = Math.max(maxRef, Math.abs(firstOut[i]));
    }
    const perMin = wasmSec * (60 * sr) / (types.SEGMENT_SAMPLES * 0.75);
    console.log(`\n== onnxruntime-web WASM (1 thread): session ${fmt(createSec, 1)} s, one segment ${fmt(wasmSec)} s (~${Math.round(perMin)} s per minute of audio); max |diff| vs native ${maxDiff.toExponential(2)} (max |out| ${fmt(maxRef, 3)})`);
    if (!(maxDiff < 1e-2)) {
      console.log('FAIL: onnxruntime-web output differs from onnxruntime-node');
      failed = true;
    }
    await ws.release();
  }
  await session.release();

  if (!(-report.leakDb >= minAtten)) {
    console.log(`FAIL: guitar attenuated by only ${fmt(-report.leakDb)} dB in the backing (need >= ${minAtten} dB)`);
    failed = true;
  }
  if (!(report.guitarEnvelopeCorr >= 0.5)) {
    console.log(`FAIL: guitar stem does not follow the true guitar (envelope correlation ${fmt(report.guitarEnvelopeCorr, 3)})`);
    failed = true;
  }
  console.log(failed ? '\nSMOKE TEST FAILED' : '\nSMOKE TEST PASSED');
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await server.close();
}
process.exit(failed ? 1 : 0);
