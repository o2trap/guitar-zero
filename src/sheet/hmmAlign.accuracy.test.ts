/**
 * Sheet-alignment accuracy on realistic full-band synthetic songs (analysis/evalSynth.ts): the REAL
 * analyser computes the per-beat chord scores from the rendered audio, the aligner gets the TRUE
 * chord sequence as a pasted sheet, and the result is scored against the ground truth (time-weighted,
 * exact chord label incl. 7ths; the count-in must come out as "N"). Filler regions are written as "N"
 * here (`fillerLabels: 'none'`), so only the sheet alignment itself is measured.
 * More scenarios (sections, capo mistakes, wrong song, missing intro): hmmAlign.scenarios.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { EssentiaInstance, EssentiaWASMModule } from '../analysis/essentiaTypes';
import { analyzeRaw, type RawAnalysis } from '../analysis/essentiaAnalyzer';
import { EVAL_SONGS, EVAL_VARIANTS, renderEvalCase, type EvalCase, type RenderedSong } from '../analysis/evalSynth';
import { eventsToSegments, wcsr } from '../analysis/evalMetrics';
import { progressionSheet } from './alignEvalSongs';
import { hmmAlignScores } from './hmmAlign';
import { parseSheet } from './parseSheet';

const SONGS = ['pop-I-V-vi-IV-G', 'ii-V-I-C', 'blues-12bar-A7', 'minor-Am-E7', 'ballad-C-7ths'];
const VARIANTS = { clean: EVAL_VARIANTS[0], dense: EVAL_VARIANTS[1] }; // +0 c clean; -35 c, +3 % tempo, dense mix

interface Analysed {
  c: EvalCase;
  song: RenderedSong;
  raw: RawAnalysis;
}
const cases: Record<'clean' | 'dense', Analysed[]> = { clean: [], dense: [] };

beforeAll(async () => {
  // Yield between songs: these loops are CPU-heavy and a >60 s synchronous stretch starves
  // vitest's worker RPC ("Timeout calling onTaskUpdate") on slower CI machines.
  const wasm = essentiaPkg.EssentiaWASM as EssentiaWASMModule;
  const essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
  for (const mix of ['clean', 'dense'] as const) {
    for (const id of SONGS) {
      const spec = EVAL_SONGS.find((s) => s.id === id)!;
      const c: EvalCase = { id: `${id}-${mix}`, spec, variant: VARIANTS[mix] };
      const song = renderEvalCase(c);
      const raw = analyzeRaw(essentia, wasm, song.samples, song.sampleRate, undefined, { includeScores: true });
      cases[mix].push({ c, song, raw });
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}, 240_000);

function accuracy({ c, song, raw }: Analysed, notation: 'bars' | 'plain', passes: number): number {
  const sheet = parseSheet(progressionSheet(c.spec, passes, notation));
  const a = hmmAlignScores(sheet, raw.scores!, { beats: raw.beat.beats, duration: song.duration, fillerLabels: 'none', transposeSearch: 'never' });
  return wcsr(song.truth, eventsToSegments(a.chords)).sevenths;
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

describe('hmmAlign accuracy with the true chord sequence (full-band synthetic mixes)', () => {
  it.each([
    ['clean', 0.95, 0.93],
    ['dense', 0.9, 0.85],
  ] as const)('%s mixes: mean >= %f, every song >= %f', (mix, minMean, minEach) => {
    const rows: string[] = [];
    const byNotation: Record<string, number[]> = { bars: [], plain: [], once: [] };
    for (const x of cases[mix]) {
      const bars = accuracy(x, 'bars', x.c.spec.repeats); // "| G | D | Em | C |" (beat hints), every pass written out
      const plain = accuracy(x, 'plain', x.c.spec.repeats); // "G D Em C" chord lines, every pass written out
      const once = accuracy(x, 'plain', 1); // progression listed once, the song repeats it (section-aware)
      byNotation.bars.push(bars);
      byNotation.plain.push(plain);
      byNotation.once.push(once);
      rows.push(`  ${x.c.id.padEnd(24)} bars ${pct(bars)}  plain ${pct(plain)}  listed-once ${pct(once)}`);
      for (const v of [bars, plain, once]) expect(v, x.c.id).toBeGreaterThanOrEqual(minEach);
    }
    rows.push(`  ${'MEAN'.padEnd(24)} bars ${pct(mean(byNotation.bars))}  plain ${pct(mean(byNotation.plain))}  listed-once ${pct(mean(byNotation.once))}`);
    console.info(`hmmAlign accuracy, ${mix} mixes (time-weighted, exact labels):\n${rows.join('\n')}`);
    for (const k of Object.keys(byNotation)) expect(mean(byNotation[k]), k).toBeGreaterThanOrEqual(minMean);
  });

  it('beats the automatic chord analysis on the same audio', () => {
    for (const mix of ['clean', 'dense'] as const) {
      const auto = mean(cases[mix].map(({ song, raw }) => wcsr(song.truth, eventsToSegments(raw.chords)).sevenths));
      const aligned = mean(cases[mix].map((x) => accuracy(x, 'plain', x.c.spec.repeats)));
      console.info(`${mix}: automatic chords ${pct(auto)} → aligned sheet ${pct(aligned)}`);
      expect(aligned).toBeGreaterThan(auto);
    }
  });
});
