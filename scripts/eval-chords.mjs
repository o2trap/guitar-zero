#!/usr/bin/env node
/**
 * Chord-recognition evaluation (Node). Runs the SAME analyser the app uses (src/analysis/*.ts,
 * loaded through Vite's SSR module loader) on:
 *   - the synthetic full-band suite (src/analysis/evalSynth.ts: ground truth known), and/or
 *   - your own local recordings with a .lab ground-truth file.
 *
 * Usage:
 *   node scripts/eval-chords.mjs                       # synthetic suite, baseline vs new
 *   node scripts/eval-chords.mjs --ablate              # + one row per pipeline component switched off
 *   node scripts/eval-chords.mjs --holdout             # held-out seeds / tunings / tempi (generalisation check)
 *   node scripts/eval-chords.mjs --only piano-rock     # cases whose id contains the text
 *   node scripts/eval-chords.mjs --configs new         # only some configs (baseline,new,...)
 *   node scripts/eval-chords.mjs --write-wav           # also write the synthetic mixes to eval-local/
 *   node scripts/eval-chords.mjs song.wav song.lab [other.wav other.lab ...]
 *
 * .lab format: one "start end label" per line (seconds; Harte "C:maj", "A:min7", "G:7", "N" or simple
 * "C", "Am7", "Bb"). Only WAV is decoded here; convert anything else first:
 *   ffmpeg -i song.mp3 -ac 1 -ar 44100 song.wav
 * Keep recordings and .lab files out of git (eval-local/ and *.lab are ignored).
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return false;
  argv.splice(i, 1);
  return true;
};
const option = (name) => {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return null;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};

const ablate = flag('--ablate');
const holdout = flag('--holdout');
const writeWav = flag('--write-wav');
const verbose = flag('--verbose');
const only = option('--only');
const configFilter = option('--configs');
const files = argv.filter((a) => !a.startsWith('--'));

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const analyzer = await server.ssrLoadModule('/src/analysis/essentiaAnalyzer.ts');
  const synth = await server.ssrLoadModule('/src/analysis/evalSynth.ts');
  const metrics = await server.ssrLoadModule('/src/analysis/evalMetrics.ts');
  const wav = await server.ssrLoadModule('/src/analysis/wav.ts');

  const require = createRequire(import.meta.url);
  const pkg = require('essentia.js');
  const essentia = new pkg.Essentia(pkg.EssentiaWASM);
  const wasm = pkg.EssentiaWASM;

  const configs = [
    { name: 'baseline', opts: { engine: 'legacy' } },
    { name: 'new', opts: {} },
  ];
  if (ablate) configs.push(...synth.EVAL_ABLATIONS.map((a) => ({ name: a.name, opts: a.options })));
  const active = configFilter ? configs.filter((c) => configFilter.split(',').includes(c.name)) : configs;

  // Items: { id, samples, sampleRate, truth, detuned }
  const items = [];
  if (files.length) {
    if (files.length % 2) throw new Error('Pass audio and .lab files in pairs: song.wav song.lab');
    for (let i = 0; i < files.length; i += 2) {
      const [audioPath, labPath] = [files[i], files[i + 1]];
      if (!/\.wav$/i.test(audioPath)) {
        throw new Error(`${audioPath}: only WAV is supported. Convert first: ffmpeg -i "${audioPath}" -ac 1 -ar 44100 out.wav`);
      }
      const dec = wav.decodeWav(new Uint8Array(readFileSync(audioPath)));
      const truth = metrics.parseLab(readFileSync(labPath, 'utf8'));
      items.push({ id: basename(audioPath), samples: dec.samples, sampleRate: dec.sampleRate, truth, group: 'local' });
    }
  } else {
    const cases = (holdout ? synth.HOLDOUT_SUITE : synth.EVAL_SUITE).filter((c) => !only || c.id.includes(only));
    if (writeWav) mkdirSync(resolve(root, 'eval-local'), { recursive: true });
    for (const c of cases) {
      const t = performance.now();
      const r = synth.renderEvalCase(c);
      if (verbose) console.error(`rendered ${c.id} (${r.duration.toFixed(1)} s) in ${(performance.now() - t).toFixed(0)} ms`);
      if (writeWav) {
        writeFileSync(resolve(root, 'eval-local', `${c.id}.wav`), wav.encodeWav16(r.samples, r.sampleRate));
        writeFileSync(resolve(root, 'eval-local', `${c.id}.lab`), r.truth.map((s) => `${s.start.toFixed(3)}\t${s.end.toFixed(3)}\t${s.label}`).join('\n') + '\n');
      }
      items.push({ id: c.id, samples: r.samples, sampleRate: r.sampleRate, truth: r.truth, group: c.variant.mix === 'dense' ? 'dense' : 'clean' });
    }
  }

  const results = {}; // config -> [{id, group, dur, wcsr, ms, nEst, nRef}]
  for (const cfg of active) {
    results[cfg.name] = [];
    for (const it of items) {
      const t = performance.now();
      const raw = analyzer.analyzeRaw(essentia, wasm, it.samples, it.sampleRate, undefined, cfg.opts);
      const ms = performance.now() - t;
      const est = metrics.eventsToSegments(raw.chords);
      const w = metrics.wcsr(it.truth, est);
      const dur = it.samples.length / it.sampleRate;
      results[cfg.name].push({ id: it.id, group: it.group, dur, w, ms, nEst: est.filter((s) => s.label !== 'N').length, nRef: it.truth.filter((s) => s.label !== 'N').length });
      if (verbose) {
        console.error(`${cfg.name} ${it.id}: root ${pct(w.root)} majmin ${pct(w.majmin)} 7ths ${pct(w.sevenths)} (${ms.toFixed(0)} ms)`);
        if (verbose && files.length) console.error(raw.chords.map((c) => `${c.time.toFixed(2)} ${c.chord}`).join(' | '));
      }
    }
  }

  // Per-case table.
  const names = active.map((c) => c.name);
  console.log('\nPer case (majmin % / sevenths %):');
  console.log(pad('case', 30) + names.map((n) => pad(n, 18)).join(''));
  items.forEach((it, i) => {
    console.log(pad(it.id, 30) + names.map((n) => pad(`${pct(results[n][i].w.majmin)} / ${pct(results[n][i].w.sevenths)}`, 18)).join(''));
  });

  // Aggregates (weighted by evaluated time, as MIREX does).
  const groups = [...new Set(items.map((i) => i.group))];
  console.log('\nSummary (duration-weighted WCSR; ms/min = analysis time per minute of audio):');
  console.log(pad('config', 22) + pad('group', 10) + pad('root', 8) + pad('majmin', 8) + pad('7ths', 8) + pad('seg/ref', 9) + 'ms/min');
  for (const n of names) {
    for (const g of [...groups, 'all']) {
      const rs = results[n].filter((r) => g === 'all' || r.group === g);
      if (!rs.length) continue;
      const agg = (k) => rs.reduce((s, r) => s + r.w[k] * r.w.totals[k], 0) / Math.max(1e-9, rs.reduce((s, r) => s + r.w.totals[k], 0));
      const totalDur = rs.reduce((s, r) => s + r.dur, 0);
      const msPerMin = rs.reduce((s, r) => s + r.ms, 0) / (totalDur / 60);
      const seg = rs.reduce((s, r) => s + r.nEst, 0) / Math.max(1, rs.reduce((s, r) => s + r.nRef, 0));
      console.log(pad(n, 22) + pad(g, 10) + pad(pct(agg('root')), 8) + pad(pct(agg('majmin')), 8) + pad(pct(agg('sevenths')), 8) + pad(seg.toFixed(2), 9) + msPerMin.toFixed(0));
    }
  }
} finally {
  await server.close();
}

function pct(x) {
  return (100 * x).toFixed(1);
}
function pad(s, n) {
  s = String(s);
  return s.length >= n ? s.slice(0, n - 1) + ' ' : s + ' '.repeat(n - s.length);
}
