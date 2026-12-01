#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Stem-separation smoke test with the REAL model (CI: .github/workflows/stems-smoke.yml).
 *
 * Runs the same pre/post-processing the browser Worker uses (src/stems/pipeline.ts, ortRunner.ts,
 * backing.ts, loaded through Vite's SSR module loader) on onnxruntime-node, over synthetic songs
 * with a KNOWN guitar part (src/mic/guitarSynth.ts strums) on top of a guitar-less band
 * (src/analysis/evalSynth.ts: piano, bass, drums, vocal). Cases:
 *   electric  - overdriven, double-tracked (L/R) rhythm guitar: the typical "guitar part" (GATED)
 *   acoustic  - clean Karplus-Strong strums panned left (informative)
 *   solo      - the electric guitar alone, no band (informative: does the model call it guitar?)
 * For each: output shapes (the ORT runner throws on anything but float32 [1, 6, 2, 343980]),
 * guitar stem vs true guitar (energy-envelope correlation, SDR), guitar leakage in the backing
 * (projection of the backing on the true guitar, dB re. the mix), backing SDR, runtime.
 * With --wasm the first segment also goes through onnxruntime-web's single-threaded WASM build
 * (the browser fallback) to measure its speed and its difference to the native result.
 * With --out the gated case's mix and stems are written as float WAVs (+ report.json) so
 * scripts/stems/reference_check.py can compare against the demucs-onnx reference implementation.
 *
 * Fails (exit 1) when, for the gated case, the guitar is attenuated by less than --min-atten dB
 * (default 6) in the backing, or the guitar stem does not follow the true guitar (corr < 0.5).
 *
 * Usage: node scripts/stems/smoke.mjs model.onnx [--seconds 20] [--wasm] [--out dir] [--min-atten 6]
 *        [--cases electric,acoustic,solo]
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
const caseNames = option('--cases', 'electric,acoustic,solo').split(',');
const GATED = 'electric';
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
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const energy = (a) => dot(a, a);
const st = (x) => energy(x.left) + energy(x.right);
function diffEnergy(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}
const stDiff = (x, y) => diffEnergy(x.left, y.left) + diffEnergy(x.right, y.right);
/** Frame RMS envelope of L+R (46 ms frames, 23 ms hop). */
function envelope(x, frame = 2048, hop = 1024) {
  const out = [];
  for (let s = 0; s + frame <= x.left.length; s += hop) {
    let e = 0;
    for (let i = s; i < s + frame; i++) {
      const v = x.left[i] + x.right[i];
      e += v * v;
    }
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
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb + 1e-30);
}
/** RBJ biquad (lowpass / highpass), returns a new array. */
function biquad(x, sr, type, f0, q = 0.707) {
  const w0 = (2 * Math.PI * f0) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  const b1 = (type === 'lp' ? 1 - cos : -(1 + cos)) / a0;
  const b0 = (type === 'lp' ? (1 - cos) / 2 : (1 + cos) / 2) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}
/** Float32 stereo WAV (format 3). */
function floatWav(x, sr) {
  const n = x.left.length;
  const buf = Buffer.alloc(44 + n * 8);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 8, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 8, 28);
  buf.writeUInt16LE(8, 32);
  buf.writeUInt16LE(32, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) {
    buf.writeFloatLE(x.left[i], 44 + 8 * i);
    buf.writeFloatLE(x.right[i], 48 + 8 * i);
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

  /* ---- Synthetic material ---- */
  const spec = evalSynth.EVAL_SONGS.find((s) => s.id === 'pop-I-V-vi-IV-G');
  const song = evalSynth.renderEvalCase({ id: 'stems-smoke', spec, variant: { detuneCents: 0, seed: 1 } }, sr);
  const n = Math.min(song.samples.length, Math.round(seconds * sr));
  const band = song.samples.subarray(0, n);
  const beat = 60 / song.bpm;
  const strums = (downOnly) => {
    const ev = [];
    for (const seg of song.truth) {
      if (seg.label === 'N') continue;
      const chord = seg.label.split('/')[0];
      for (let t = seg.start, k = 0; t < seg.end - 1e-3 && t < seconds; t += beat / 2, k++) {
        const down = downOnly || k % 2 === 0;
        ev.push({ time: t, chord, direction: down ? 'down' : 'up', velocity: down ? 0.6 : 0.4, strings: down ? undefined : 4, body: !downOnly });
      }
    }
    return ev;
  };
  const rms = (x) => Math.sqrt(energy(x) / x.length);
  const acoustic = (seed) => guitarSynth.renderStrums(strums(false), sr, { duration: n / sr, seed }).subarray(0, n);
  /** Overdriven electric rhythm guitar: KS strums -> tanh drive -> "cabinet" band-limit. */
  const electric = (seed) => {
    const clean = guitarSynth.renderStrums(strums(true), sr, { duration: n / sr, seed, damp: true }).subarray(0, n);
    let pk = 1e-9;
    for (const v of clean) pk = Math.max(pk, Math.abs(v));
    let y = clean.map((v) => Math.tanh((8 * v) / pk));
    y = biquad(y, sr, 'hp', 90);
    y = biquad(biquad(y, sr, 'lp', 4500), sr, 'lp', 5500);
    return y;
  };
  const cases = {
    electric: () => ({ gl: electric(11), gr: electric(23), panL: 1, panR: 1, withBand: true, level: 1.0 }),
    acoustic: () => {
      const a = acoustic(5);
      return { gl: a, gr: a, panL: 0.85, panR: 0.5, withBand: true, level: 0.8 };
    },
    solo: () => ({ gl: electric(11), gr: electric(23), panL: 1, panR: 1, withBand: false, level: 1.0 }),
  };

  function buildCase(name) {
    const c = cases[name]();
    const g = { left: new Float32Array(n), right: new Float32Array(n) };
    const b = { left: new Float32Array(n), right: new Float32Array(n) };
    const target = c.level * rms(band);
    const kl = target / Math.max(rms(c.gl), 1e-9);
    const kr = target / Math.max(rms(c.gr), 1e-9);
    for (let i = 0; i < n; i++) {
      g.left[i] = c.gl[i] * kl * c.panL;
      g.right[i] = c.gr[i] * kr * c.panR;
      if (c.withBand) {
        b.left[i] = band[i];
        b.right[i] = band[i];
      }
    }
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(g.left[i] + b.left[i]), Math.abs(g.right[i] + b.right[i]));
    const norm = 0.9 / peak;
    for (const x of [g.left, g.right, b.left, b.right]) for (let i = 0; i < n; i++) x[i] *= norm;
    const mix = { left: g.left.map((v, i) => v + b.left[i]), right: g.right.map((v, i) => v + b.right[i]) };
    return { g, b, mix, withBand: c.withBand };
  }

  /* ---- Model ---- */
  const ort = await import('onnxruntime-node');
  let t0 = performance.now();
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
  console.log(`session: ${((performance.now() - t0) / 1000).toFixed(1)} s; inputs ${JSON.stringify(session.inputMetadata ?? session.inputNames)}; outputs ${JSON.stringify(session.outputMetadata ?? session.outputNames)}`);
  const runner = ortRunner.makeOrtRunner(ort, session);

  const results = {};
  let firstIn = null;
  let firstOut = null;
  for (const name of caseNames) {
    if (!cases[name]) throw new Error(`unknown case ${name}`);
    const { g, b, mix, withBand } = buildCase(name);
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
    const stems = await pipeline.runSeparation(mix.left, mix.right, timed, pipeline.ALL_STEMS_OUTPUTS);
    const sepSec = (performance.now() - t0) / 1000;
    for (const s of types.STEM_NAMES) {
      if (stems[s].left.length !== n || stems[s].right.length !== n) throw new Error(`stem ${s} has length ${stems[s].left.length}, expected ${n}`);
    }
    const backing = backingMod.makeBacking(stems);
    const eG = st(g);
    const alpha = (dot(backing.left, g.left) + dot(backing.right, g.right)) / eG;
    const r = {
      seconds: n / sr,
      guitarReBandDb: withBand ? db(eG / st(b)) : null,
      sepSec,
      secPerSegment: sepSec / segTimes.length,
      stemEnergyReMixDb: Object.fromEntries(types.STEM_NAMES.map((s) => [s, Number(fmt(db(st(stems[s]) / st(mix)), 1))])),
      guitarEnvelopeCorr: pearson(envelope(g), envelope(stems.guitar)),
      guitarSdrDb: db(eG / stDiff(stems.guitar, g)),
      guitarStemEnergyReTrueDb: db(st(stems.guitar) / eG),
      leakDb: 20 * Math.log10(Math.max(Math.abs(alpha), 1e-10)),
      backingResidualReGuitarDb: db(stDiff(backing, b) / eG),
      backingSdrDb: withBand ? db(st(b) / stDiff(backing, b)) : null,
    };
    results[name] = r;
    console.log(`\n== ${name}${name === GATED ? ' (gated)' : ''}: ${fmt(r.seconds, 1)} s, ${segTimes.length} segments, ${fmt(sepSec)} s (${fmt(r.secPerSegment)} s/segment native CPU)${withBand ? `, guitar ${fmt(r.guitarReBandDb, 1)} dB re band` : ''}`);
    console.log(`  stem energy re mix (dB): ${JSON.stringify(r.stemEnergyReMixDb)}`);
    console.log(`  guitar stem vs true guitar: envelope corr ${fmt(r.guitarEnvelopeCorr, 3)}, SDR ${fmt(r.guitarSdrDb)} dB, energy ${fmt(r.guitarStemEnergyReTrueDb)} dB re true`);
    console.log(`  guitar left in backing: ${fmt(r.leakDb)} dB (projection; 0 dB = as loud as in the mix) -> attenuated by ${fmt(-r.leakDb)} dB`);
    console.log(`  backing residual (est - true) re guitar: ${fmt(r.backingResidualReGuitarDb)} dB${withBand ? `; backing SDR ${fmt(r.backingSdrDb)} dB` : ''}`);

    if (outDir && name === GATED) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(resolve(outDir, 'mix.wav'), floatWav(mix, sr));
      writeFileSync(resolve(outDir, 'true-guitar.wav'), floatWav(g, sr));
      writeFileSync(resolve(outDir, 'est-backing.wav'), floatWav(backing, sr));
      for (const s of types.STEM_NAMES) writeFileSync(resolve(outDir, `est-${s}.wav`), floatWav(stems[s], sr));
    }
  }

  /* ---- Browser fallback path: onnxruntime-web, single-threaded WASM ---- */
  if (wantWasm && firstIn) {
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
    let errE = 0;
    let refE = 0;
    for (let i = 0; i < y.length; i++) {
      const d = y[i] - firstOut[i];
      maxDiff = Math.max(maxDiff, Math.abs(d));
      maxRef = Math.max(maxRef, Math.abs(firstOut[i]));
      errE += d * d;
      refE += firstOut[i] * firstOut[i];
    }
    const perMin = (wasmSec * (60 * sr)) / (types.SEGMENT_SAMPLES * 0.75);
    results.wasm = { createSec, secPerSegment: wasmSec, secPerMinute: perMin, maxAbsDiff: maxDiff, snrVsNativeDb: db(refE / errE) };
    console.log(`\n== onnxruntime-web WASM (1 thread): session ${fmt(createSec, 1)} s, one segment ${fmt(wasmSec)} s (~${Math.round(perMin)} s per minute of audio); vs native: max |diff| ${maxDiff.toExponential(2)} (max |out| ${fmt(maxRef, 3)}), SNR ${fmt(db(refE / errE), 1)} dB`);
    if (!(db(refE / errE) > 40)) {
      console.log('FAIL: onnxruntime-web output differs from onnxruntime-node');
      failed = true;
    }
    await ws.release();
  }
  await session.release();
  if (outDir) writeFileSync(resolve(outDir, 'report.json'), JSON.stringify(results, null, 2));

  const gated = results[GATED];
  if (gated) {
    if (!(-gated.leakDb >= minAtten)) {
      console.log(`FAIL: guitar attenuated by only ${fmt(-gated.leakDb)} dB in the backing (need >= ${minAtten} dB)`);
      failed = true;
    }
    if (!(gated.guitarEnvelopeCorr >= 0.5)) {
      console.log(`FAIL: guitar stem does not follow the true guitar (envelope correlation ${fmt(gated.guitarEnvelopeCorr, 3)})`);
      failed = true;
    }
  }
  console.log(failed ? '\nSMOKE TEST FAILED' : '\nSMOKE TEST PASSED');
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await server.close();
}
process.exit(failed ? 1 : 0);
