/**
 * Accuracy guard on realistic full-band synthetic songs (see evalSynth.ts). The full suite, with
 * baseline comparison and ablations, is `node scripts/eval-chords.mjs`; this runs two hard cases so
 * a regression in the chord pipeline fails CI. Thresholds sit ~8 points under current results.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { EssentiaInstance, EssentiaWASMModule } from './essentiaTypes';
import { analyzeRaw } from './essentiaAnalyzer';
import { EVAL_SUITE, renderEvalCase } from './evalSynth';
import { eventsToSegments, wcsr } from './evalMetrics';

let essentia: EssentiaInstance;
let wasm: EssentiaWASMModule;
beforeAll(() => {
  wasm = essentiaPkg.EssentiaWASM as EssentiaWASMModule;
  essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
});

describe('chord accuracy on full-band synthetic mixes', () => {
  it.each([
    // Billy-Joel-style piano rock in F (C7, Bb, F/A, Gm7), band 35 cents flat, dense commercial mix.
    ['piano-rock-F@-35c-dense', 0.87, 0.85],
    // ii-V-I with 7ths throughout, band 20 cents sharp.
    ['ii-V-I-C@+20c', 0.87, 0.65],
  ])('%s: majmin >= %f, sevenths >= %f', (id, minMajmin, minSevenths) => {
    const c = EVAL_SUITE.find((x) => x.id === id);
    expect(c, id).toBeDefined();
    const song = renderEvalCase(c!);
    const raw = analyzeRaw(essentia, wasm, song.samples, song.sampleRate);
    const w = wcsr(song.truth, eventsToSegments(raw.chords));
    expect(w.majmin).toBeGreaterThanOrEqual(minMajmin);
    expect(w.sevenths).toBeGreaterThanOrEqual(minSevenths);
  });
});
