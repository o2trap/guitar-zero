#!/usr/bin/env node
/**
 * Offline chord-model tuning on a benchmark feature dump (BENCH_DUMP_FEATURES=1, see
 * docs/BENCHMARK.md "Feature dump"). Re-decodes every song from its dumped chroma with the
 * analyser's own frame decoder (src/analysis/frameDecoder.ts) and candidate chord-model options,
 * then reports the benchmark metrics per split (GuitarSet: TRAIN = players 00-02, TEST = 03-05)
 * and per style. The audio front end (chroma, beats, silence gate) is NOT re-run: changes to it
 * can't be evaluated here.
 *
 * Usage:
 *   node scripts/benchmark/tune-offline.mjs <features.json>                 # current defaults
 *   node scripts/benchmark/tune-offline.mjs <features.json> --check         # + reproduction check vs the CI run
 *   node scripts/benchmark/tune-offline.mjs <features.json> --model '{"meanChordSeconds":4}'
 *   node scripts/benchmark/tune-offline.mjs <features.json> --ablate        # one row per change in ABLATIONS
 *   node scripts/benchmark/tune-offline.mjs <features.json> --search        # coordinate descent on TRAIN only
 *   node scripts/benchmark/tune-offline.mjs <features.json> --model '{...}' --prune  # TRAIN cost of reverting each option
 *   node scripts/benchmark/tune-offline.mjs <features.json> --cv            # leave-one-TRAIN-player-out CV of --search
 *   node scripts/benchmark/tune-offline.mjs <features.json> --songs         # per-song table
 *   --ref leadsheet   score against another reference (default: performed)
 *   --min-gain 0.005  smallest TRAIN objective gain a --search step must bring
 *
 * The dump is CC BY 4.0 data derived from the benchmark datasets: keep it out of the repository.
 * Never select parameters by TEST score: --search only looks at TRAIN and prints TEST afterwards.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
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
const check = flag('--check');
const ablate = flag('--ablate');
const search = flag('--search');
const prune = flag('--prune');
const cv = flag('--cv');
const perSong = flag('--songs');
const reference = option('--ref') ?? 'performed';
const modelArg = option('--model');
/** Smallest TRAIN objective gain a search step must bring (about one song's worth of the shares). */
const minGain = Number(option('--min-gain') ?? 0.005);
/** --cv: the min-gain settings to compare. */
const cvGains = (option('--cv-gains') ?? '0.0001,0.005,0.01,0.02').split(',').map(Number);
const featuresPath = argv.find((a) => !a.startsWith('--')) ?? process.env.BENCH_FEATURES;
if (!featuresPath) {
  console.error('usage: node scripts/benchmark/tune-offline.mjs <features.json> [--check] [--ablate] [--search] [--model JSON]');
  process.exit(2);
}

/**
 * Chord-model options that reproduce an older ANALYSIS_VERSION with the current code (for --check on
 * a dump made by that version). The current version decodes with the defaults ({}).
 */
const VERSION_MODELS = {
  2: { powerChordPenalty: null, thirdlessMajor: 0, weakSalience: 0, m7Penalty: undefined, keyPrior: 1 },
};

/**
 * Single-change ablations (relative to the defaults, or to --model). Keys are chord-model options
 * (chordModel.ts).
 */
const ABLATIONS = {
  // ANALYSIS_VERSION 3 changes, reverted one at a time (relative to the current defaults).
  'v3 without power states': { powerChordPenalty: null },
  'v3 without thirdless->maj': { thirdlessMajor: 0 },
  'v3 without weak carry': { weakSalience: 0 },
  'v3 without m7Penalty': { m7Penalty: undefined },
  'v3 with keyPrior 1': { keyPrior: 1 },
  'v2 (all reverted)': { powerChordPenalty: null, thirdlessMajor: 0, weakSalience: 0, m7Penalty: undefined, keyPrior: 1 },
  // Experiments.
  'power chords (pen 0.05)': { powerChordPenalty: 0.05 },
  'power chords (pen 0.1)': { powerChordPenalty: 0.1 },
  'power chords (pen 0.15)': { powerChordPenalty: 0.15 },
  'no power chords': { powerChordPenalty: null },
  'thirdless->maj 0.1': { thirdlessMajor: 0.1 },
  'thirdless->maj 0.15': { thirdlessMajor: 0.15 },
  'thirdless->maj 0.2': { thirdlessMajor: 0.2 },
  'meanChord 4 s': { meanChordSeconds: 4 },
  'weak frames carry (0.5)': { weakSalience: 0.5 },
  'weak frames carry (0.7)': { weakSalience: 0.7 },
  'keyPrior 0': { keyPrior: 0 },
  'keyPrior 2': { keyPrior: 2 },
  'keyPrior 3': { keyPrior: 3 },
  'keyEmission 0.02': { keyEmission: 0.02 },
  'bassWeight 0.35': { bassWeight: 0.35 },
  'bassWeight 0.65': { bassWeight: 0.65 },
  'bassWeight 0.8': { bassWeight: 0.8 },
  'bass 3rd/5th 0.25': { bassThird: 0.25, bassFifth: 0.25 },
  'seventhPenalty 0': { seventhPenalty: 0 },
  'seventhPenalty 0.06': { seventhPenalty: 0.06 },
  'maj7Penalty 0.08': { maj7Penalty: 0.08 },
  'm7Penalty 0.05': { m7Penalty: 0.05 },
  'harmonicDecay 0.4': { harmonicDecay: 0.4 },
  'sharpness 20': { sharpness: 20 },
};
/** Candidate values per parameter for --search. */
const SEARCH_SPACE = {
  thirdlessMajor: [0, 0.1, 0.15, 0.2, 0.25, 0.3],
  powerChordPenalty: [null, -0.05, 0, 0.03, 0.06, 0.1],
  meanChordSeconds: [2, 2.5, 3, 4, 5, 6, 8],
  weakSalience: [0, 0.3, 0.5, 0.7, 0.9],
  keyPrior: [0, 0.5, 1, 1.5, 2, 3],
  bassWeight: [0.2, 0.35, 0.5, 0.65, 0.8, 1],
  bassThird: [0.15, 0.25, 0.35, 0.5, 0.7],
  bassFifth: [0.15, 0.25, 0.35, 0.5, 0.7],
  seventhPenalty: [0, 0.015, 0.03, 0.05, 0.08],
  maj7Penalty: [undefined, 0, 0.03, 0.05, 0.08, 0.12],
  m7Penalty: [undefined, 0, 0.03, 0.05, 0.08, 0.12],
  harmonicDecay: [0, 0.1, 0.2, 0.3, 0.4],
  sharpness: [8, 11, 14, 18, 24],
  noChordScore: [0.25, 0.3, 0.35, 0.4, 0.5],
  keyEmission: [0, 0.02, 0.05, 0.1],
};

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const offline = await server.ssrLoadModule('/scripts/benchmark/offline.ts');
  const frame = await server.ssrLoadModule('/src/analysis/frameDecoder.ts');
  const model = await server.ssrLoadModule('/src/analysis/chordModel.ts');
  const analyzer = await server.ssrLoadModule('/src/analysis/essentiaAnalyzer.ts');
  const require = createRequire(import.meta.url);
  const pkg = require('essentia.js');
  const essentia = new pkg.Essentia(pkg.EssentiaWASM);

  const doc = JSON.parse(readFileSync(featuresPath, 'utf8'));
  if (doc.format !== 'guitar-zero-bench-features/1') throw new Error(`unknown feature format ${doc.format}`);
  const songs = doc.songs.map((s) => offline.loadSong(s, doc.vocab));
  // Initial (chroma-only) key, as the analyser computes it: essentia Key on the chroma profile.
  const initialKeys = songs.map((s) => analyzer.keyFromChroma(essentia, s.profile, 'essentia'));
  console.log(`${songs.length} songs from ${featuresPath} (analysisVersion ${doc.analysisVersion}, commit ${String(doc.commit).slice(0, 7)}); reference: ${reference}`);
  console.log(`defaults: ${JSON.stringify(model.DEFAULT_CHORD_MODEL)}`);

  const run = (chordModel, players = null) => {
    const t0 = performance.now();
    const picked = songs.map((s, i) => [s, i]).filter(([s]) => !players || players.includes(String(s.meta.player)));
    const out = picked.map(([s, i]) => {
      const r = frame.decodeFrameChords(s.input, s.bounds, initialKeys[i], s.profile, s.duration, { chordModel });
      return { song: s, r, score: offline.scoreSong(s, r.chords, reference) };
    });
    return { out, ms: performance.now() - t0 };
  };
  const summaries = (out) => {
    const scores = out.map((o) => o.score);
    const train = scores.filter((s) => offline.splitOf(s.player) === 'train');
    return {
      train: offline.summarize(train),
      test: offline.summarize(scores.filter((s) => offline.splitOf(s.player) === 'test')),
      all: offline.summarize(scores),
      trainByPlayer: offline.majminByPlayer(train),
    };
  };

  const base = modelArg ? JSON.parse(modelArg) : {};
  const baseRun = run(base);
  console.log(`decode: ${baseRun.ms.toFixed(0)} ms for ${songs.length} songs`);
  printTable([{ name: modelArg ? 'model' : 'defaults', s: summaries(baseRun.out) }]);

  if (check) {
    // Reproduction: per-song majmin vs the CI run's, frame labels vs the dumped Viterbi labels, key,
    // decoding with the options of the analyser version that made the dump.
    const dumpVersion = doc.analysisVersion;
    const checkModel = dumpVersion === analyzer.ANALYSIS_VERSION ? {} : VERSION_MODELS[dumpVersion];
    if (!checkModel) throw new Error(`--check: no options recorded for ANALYSIS_VERSION ${dumpVersion} (see VERSION_MODELS)`);
    let labelSame = 0;
    let labelTot = 0;
    let keySame = 0;
    const diffs = [];
    for (const { song, r, score } of run(checkModel).out) {
      for (let j = 0; j < r.labels.length; j++) {
        labelTot++;
        if (r.labels[j] === song.dumpedLabels[j]) labelSame++;
      }
      const k = song.dumpedKey;
      if ((k === null && r.key === null) || (k && r.key && k.tonic === r.key.tonic && k.minor === r.key.minor)) keySame++;
      if (song.dumpedWcsr) diffs.push({ id: song.id, ci: song.dumpedWcsr.majmin, off: score.w.majmin });
    }
    const big = diffs.filter((d) => Math.abs(d.ci - d.off) > 0.02).sort((a, b) => Math.abs(b.ci - b.off) - Math.abs(a.ci - a.off));
    const meanCi = diffs.reduce((a, d) => a + d.ci, 0) / diffs.length;
    const meanOff = diffs.reduce((a, d) => a + d.off, 0) / diffs.length;
    console.log(`\nReproduction (ANALYSIS_VERSION ${dumpVersion} options ${JSON.stringify(checkModel)} vs the dump): frame labels identical ${pct(labelSame / labelTot)}%, key identical ${keySame}/${songs.length}`);
    console.log(`  mean per-song majmin: CI ${pct(meanCi)}  offline ${pct(meanOff)}; songs differing by > 2 pt: ${big.length}`);
    for (const d of big.slice(0, 10)) console.log(`  ${d.id.padEnd(26)} CI ${pct(d.ci)}  offline ${pct(d.off)}`);
  }

  if (ablate) {
    const rows = [{ name: 'defaults', s: summaries(run({}).out) }];
    for (const [name, opts] of Object.entries(ABLATIONS)) rows.push({ name, s: summaries(run({ ...base, ...opts }).out) });
    printTable(rows);
  }

  /**
   * Coordinate descent over SEARCH_SPACE, scored only on songs of `players` (objective: offline.objective
   * on those songs; a step must also keep every one of those players within 1 pt of majmin).
   */
  const coordinateDescent = (start, players, gain, log) => {
    const evalOn = (opts) => {
      const scores = run(opts, players).out.map((o) => o.score);
      return { objective: offline.objective(offline.summarize(scores)), byPlayer: offline.majminByPlayer(scores) };
    };
    let cur = { ...start };
    let best = evalOn(cur);
    log(`search start (players ${players.join(',')}): objective ${best.objective.toFixed(4)} ${fmtPlayers(best.byPlayer)}`);
    for (let pass = 0; pass < 4; pass++) {
      let improved = false;
      for (const [param, values] of Object.entries(SEARCH_SPACE)) {
        for (const v of values) {
          const cand = { ...cur, [param]: v };
          const ev = evalOn(cand);
          if (offline.acceptStep(ev, best, 0.01, gain)) {
            best = ev;
            cur = cand;
            improved = true;
            log(`  pass ${pass} ${param}=${JSON.stringify(v)} -> ${ev.objective.toFixed(4)} ${fmtPlayers(ev.byPlayer)}`);
          }
        }
      }
      if (!improved) break;
    }
    return cur;
  };
  const trainPlayers = [...offline.TRAIN_PLAYERS];

  if (cv) {
    // Leave-one-TRAIN-player-out: search on two training players, score the third. Chooses the
    // search's complexity (min gain per step) without touching TEST.
    console.log('\nCV within TRAIN (search on 2 players, score the held-out training player):');
    for (const gain of cvGains) {
      const held = [];
      for (const p of trainPlayers) {
        const fit = coordinateDescent(base, trainPlayers.filter((x) => x !== p), gain, () => {});
        const scores = run(fit, [p]).out.map((o) => o.score);
        const before = offline.summarize(run(base, [p]).out.map((o) => o.score));
        const after = offline.summarize(scores);
        held.push({ p, before, after, fit });
        console.log(`  min-gain ${gain} held-out ${p}: majmin ${pct(before.majmin)} -> ${pct(after.majmin)}, objective ${offline.objective(before).toFixed(4)} -> ${offline.objective(after).toFixed(4)}  (${Object.keys(fit).length} options)`);
      }
      const m = (f) => held.reduce((a, h) => a + f(h), 0) / held.length;
      console.log(`  min-gain ${gain} MEAN held-out training player: majmin ${pct(m((h) => h.before.majmin))} -> ${pct(m((h) => h.after.majmin))}, objective gain ${m((h) => offline.objective(h.after) - offline.objective(h.before)).toFixed(4)}`);
    }
  }

  if (search) {
    // Coordinate descent on TRAIN only; TEST is printed for the final point and never used to choose.
    const cur = coordinateDescent(base, trainPlayers, minGain, (l) => console.log(l));
    console.log(`search result: ${JSON.stringify(cur)}`);
    printTable([
      { name: 'start', s: summaries(run(base).out) },
      { name: 'searched', s: summaries(run(cur).out) },
    ]);
  }

  if (prune) {
    // Revert each option of --model to its default, one at a time (TRAIN objective only).
    const evalTrain = (opts) => {
      const s = summaries(run(opts).out);
      return { objective: offline.objective(s.train), majmin: s.train.majmin, byPlayer: s.trainByPlayer };
    };
    const full = evalTrain(base);
    console.log(`\nprune: full TRAIN objective ${full.objective.toFixed(4)} majmin ${pct(full.majmin)} ${fmtPlayers(full.byPlayer)}`);
    for (const key of Object.keys(base)) {
      const { [key]: _drop, ...rest } = base;
      const e = evalTrain(rest);
      console.log(`  without ${key.padEnd(20)} objective ${(e.objective - full.objective >= 0 ? '+' : '') + (e.objective - full.objective).toFixed(4)}  majmin ${pct(e.majmin)}  ${fmtPlayers(e.byPlayer)}`);
    }
  }

  if (perSong) {
    console.log('\nsong                        split  majmin  root   est/ref  key');
    for (const { song, r, score } of baseRun.out) {
      const k = r.key ? model.NOTE_NAMES_SHARP[r.key.tonic] + (r.key.minor ? 'm' : '') : '-';
      console.log(
        `${song.id.padEnd(28)}${offline.splitOf(score.player).padEnd(7)}${pct(score.w.majmin).padStart(6)}  ${pct(score.w.root).padStart(5)}  ${String(score.nEst).padStart(3)}/${String(score.nRef).padEnd(4)} ${k}`,
      );
    }
  }
} finally {
  await server.close();
}

function fmtPlayers(byPlayer) {
  return Object.entries(byPlayer)
    .map(([p, v]) => `${p}:${pct(v)}`)
    .join(' ');
}

function printTable(rows) {
  const styles = [...new Set(rows.flatMap((r) => Object.keys(r.s.all.byStyle)))].sort();
  console.log(
    '\n' +
      pad('config', 26) +
      pad('split', 6) +
      pad('majmin', 8) +
      pad('mean', 7) +
      pad('>=80', 6) +
      pad('>=70', 6) +
      pad('>=50', 6) +
      pad('root', 7) +
      pad('7ths', 7) +
      pad('seg', 6) +
      styles.map((s) => pad(s, 6)).join(''),
  );
  for (const r of rows) {
    for (const split of ['train', 'test', 'all']) {
      const s = r.s[split];
      console.log(
        pad(split === 'train' ? r.name : '', 26) +
          pad(split, 6) +
          pad(pct(s.majmin), 8) +
          pad(pct(s.meanMajmin), 7) +
          pad(pct(s.ge80), 6) +
          pad(pct(s.ge70), 6) +
          pad(pct(s.ge50), 6) +
          pad(pct(s.root), 7) +
          pad(pct(s.sevenths), 7) +
          pad(s.segRatio.toFixed(2), 6) +
          styles.map((st) => pad(s.byStyle[st] === undefined ? '-' : pct(s.byStyle[st]), 6)).join('') +
          (split === 'train' ? ' ' + fmtPlayers(r.s.trainByPlayer) : ''),
      );
    }
  }
}

function pct(x) {
  return (100 * x).toFixed(1);
}
function pad(s, n) {
  s = String(s);
  return s.length >= n ? s.slice(0, n - 1) + ' ' : s + ' '.repeat(n - s.length);
}
