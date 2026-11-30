/**
 * Sheets that don't match the recording exactly, on realistic full-band synthetic songs (real
 * analyser, see alignEvalSongs.ts): sections listed once while the song repeats them, a capo
 * mistake (auto-transpose), the wrong song, and an intro the sheet leaves out.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { EssentiaInstance, EssentiaWASMModule } from '../analysis/essentiaTypes';
import { analyzeRaw, type RawAnalysis } from '../analysis/essentiaAnalyzer';
import { renderEvalCase, type RenderedSong } from '../analysis/evalSynth';
import { eventsToSegments, wcsr, type LabeledSegment } from '../analysis/evalMetrics';
import type { ChordEvent } from '../types';
import { alignCase, INTRO_SECTIONS, INTRO_SONG, STRUCT_SECTIONS, STRUCT_SONG, sheetText } from './alignEvalSongs';
import { hmmAlignScores, hmmAlignTransposed, type HmmAlignOptions } from './hmmAlign';
import { parseSheet } from './parseSheet';

type Mix = 'clean' | 'dense';
interface Analysed {
  song: RenderedSong;
  raw: RawAnalysis;
}
const struct = {} as Record<Mix, Analysed>;
const intro = {} as Record<Mix, Analysed>;
const MIXES: Mix[] = ['clean', 'dense'];

beforeAll(async () => {
  // Yield between songs: these loops are CPU-heavy and a >60 s synchronous stretch starves
  // vitest's worker RPC ("Timeout calling onTaskUpdate") on slower CI machines.
  const wasm = essentiaPkg.EssentiaWASM as EssentiaWASMModule;
  const essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
  const run = (c: ReturnType<typeof alignCase>): Analysed => {
    const song = renderEvalCase(c);
    return { song, raw: analyzeRaw(essentia, wasm, song.samples, song.sampleRate, undefined, { includeScores: true }) };
  };
  for (const mix of MIXES) {
    struct[mix] = run(alignCase(STRUCT_SONG, mix));
    await new Promise((r) => setTimeout(r, 0));
    intro[mix] = run(alignCase(INTRO_SONG, mix));
    await new Promise((r) => setTimeout(r, 0));
  }
}, 240_000);

const opts = ({ song, raw }: Analysed, extra: HmmAlignOptions = {}): HmmAlignOptions => ({ beats: raw.beat.beats, duration: song.duration, ...extra });
const acc = (truth: LabeledSegment[], chords: ChordEvent[]) => wcsr(truth, eventsToSegments(chords)).sevenths;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** Verse, Chorus and Bridge listed once; the song plays Verse Chorus Verse Chorus Bridge Chorus. */
const onceSheet = (notation: 'bars' | 'plain') => sheetText((['Verse', 'Chorus', 'Bridge'] as const).map((s) => [s, STRUCT_SECTIONS[s]] as const), notation);

describe('hmmAlign: sheet lists each section once (section-aware mode)', () => {
  it.each(MIXES)('%s mix: recovers >= 90%% where strict alignment cannot', (mix) => {
    const x = struct[mix];
    for (const notation of ['plain', 'bars'] as const) {
      const sheet = parseSheet(onceSheet(notation));
      const a = hmmAlignScores(sheet, x.raw.scores!, opts(x, { fillerLabels: 'none' }));
      const strict = hmmAlignScores(sheet, x.raw.scores!, opts(x, { fillerLabels: 'none', mode: 'strict' }));
      const got = acc(x.song.truth, a.chords);
      console.info(`sections listed once, ${mix}, ${notation}: ${pct(got)} (mode ${a.mode}, ${a.jumps} jumps, confidence ${pct(a.confidence)}); strict only: ${pct(acc(x.song.truth, strict.chords))}`);
      expect(a.mode).toBe('sections');
      expect(a.jumps).toBe(2); // Chorus → Verse and Bridge → Chorus are jumps; Verse → Chorus → Bridge follow the sheet
      expect(a.matches).toBe(true);
      expect(got).toBeGreaterThanOrEqual(0.9);
      expect(acc(x.song.truth, strict.chords)).toBeLessThan(0.7);
    }
  });
});

describe('hmmAlign: capo mistake → automatic transposition', () => {
  it.each(MIXES)('%s mix: a sheet that sounds 2 semitones too high is flagged and the fix is found', (mix) => {
    const x = struct[mix];
    // The sheet says "Capo 2" but the recording is played without one: every chord sounds +2.
    const sheet = parseSheet(`Capo 2\n${onceSheet('plain')}`);
    expect(sheet.capo).toBe(2);
    const a = hmmAlignScores(sheet, x.raw.scores!, opts(x));
    expect(a.matches).toBe(false);
    expect(a.suggestion).toMatchObject({ semitones: -2, matches: true });
    const fixed = hmmAlignTransposed(sheet, x.raw.scores!, a.suggestion!.semitones, opts(x, { fillerLabels: 'none' }));
    const got = acc(x.song.truth, fixed.chords);
    console.info(`capo mistake, ${mix}: as written confidence ${pct(a.confidence)}; suggested ${a.suggestion!.semitones} (confidence ${pct(a.suggestion!.confidence)}) → ${pct(got)}`);
    expect(got).toBeGreaterThanOrEqual(0.9);
  });
});

describe('hmmAlign: wrong song', () => {
  it.each(MIXES)('%s mix: a sheet of another song gets a low confidence', (mix) => {
    const x = struct[mix];
    const blues = hmmAlignScores(parseSheet('[Verse]\nA7 D7 A7 A7\nD7 D7 A7 A7\nE7 D7 A7 E7'), x.raw.scores!, opts(x));
    const other = hmmAlignScores(parseSheet(sheetText((['Verse', 'Chorus'] as const).map((s) => [s, INTRO_SECTIONS[s]] as const), 'plain')), x.raw.scores!, opts(x));
    console.info(`wrong song, ${mix}: 12-bar blues sheet ${pct(blues.confidence)} (best key ${pct(blues.suggestion?.confidence ?? blues.confidence)}), C-Am-F-G sheet ${pct(other.confidence)}`);
    for (const r of [blues, other]) {
      expect(r.matches).toBe(false);
      expect(r.confidence).toBeLessThan(0.5);
    }
    // No transposition makes the blues fit either.
    expect(blues.suggestion?.matches ?? false).toBe(false);
  });
});

describe('hmmAlign: intro missing from the sheet', () => {
  it.each(MIXES)('%s mix: the intro is absorbed and the verse starts on time', (mix) => {
    const x = intro[mix];
    const verseStart = x.song.truth.find((s, i) => i > 0 && s.label === 'C')!.start;
    const fromVerse: LabeledSegment[] = [{ start: 0, end: verseStart, label: 'X' }, ...x.song.truth.filter((s) => s.start >= verseStart - 1e-6)];
    const beat = 60 / x.song.bpm;
    for (const notation of ['bars', 'plain'] as const) {
      const sheet = parseSheet(sheetText((['Verse', 'Chorus', 'Verse', 'Chorus'] as const).map((s) => [s, INTRO_SECTIONS[s]] as const), notation));
      const none = hmmAlignScores(sheet, x.raw.scores!, opts(x, { fillerLabels: 'none' }));
      const auto = hmmAlignScores(sheet, x.raw.scores!, opts(x));
      // With 'none' the intro (count-in + 4 chorded bars) is all "N" up to the sheet's first chord.
      const first = none.chords.find((e) => e.chord !== 'N')!;
      const got = acc(fromVerse, none.chords);
      console.info(`missing intro, ${mix}, ${notation}: first sheet chord ${first.chord} at ${first.time.toFixed(2)} s (verse starts ${verseStart.toFixed(2)} s); accuracy from the verse ${pct(got)}; mode ${none.mode}`);
      expect(first.chord).toBe('C');
      expect(Math.abs(first.time - verseStart)).toBeLessThanOrEqual(1.25 * beat);
      expect(got).toBeGreaterThanOrEqual(0.9);
      // By default the absorbed intro keeps the automatic chords instead of sheet chords.
      expect(auto.chords.filter((e) => e.time < verseStart - beat).every((e) => !['C', 'Am'].includes(e.chord))).toBe(true);
    }
  });
});
