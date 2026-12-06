/**
 * Unit tests of the HMM sheet aligner on synthetic per-beat chord evidence: chroma frames built from
 * chord templates plus noise, scored by the analyser's own emission model (chordModel.emissionLogLik).
 * The audio-based accuracy tests are hmmAlign.accuracy.test.ts and hmmAlign.scenarios.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { ChordEvent } from '../types';
import { synthScores, SYNTH_BEAT as BEAT } from './alignEvalSongs';
import { transposeLabel } from './chordToken';
import { hmmAlignScores, hmmAlignTransposed } from './hmmAlign';
import { parseSheet } from './parseSheet';

/** Expand [label, beats] runs to one label per beat. */
const expand = (runs: ReadonlyArray<readonly [string, number]>) => runs.flatMap(([l, b]) => Array<string>(b).fill(l));

/** Share of beats where `events` has the label of `truth` (one label per beat). */
function frameAccuracy(events: ChordEvent[], truth: string[], from = 0): number {
  let hit = 0;
  let total = 0;
  for (let f = from; f < truth.length; f++) {
    const t = (f + 0.5) * BEAT;
    const e = events.find((x) => t >= x.time && t < x.time + x.duration);
    const want = truth[f] === '' ? 'N' : truth[f];
    total++;
    if (e?.chord === want) hit++;
  }
  return hit / total;
}

function expectTrack(events: ChordEvent[], duration: number) {
  expect(events[0].time).toBe(0);
  for (let i = 1; i < events.length; i++) expect(events[i].time).toBeCloseTo(events[i - 1].time + events[i - 1].duration, 3);
  const last = events[events.length - 1];
  expect(last.time + last.duration).toBeCloseTo(duration, 3);
}

const VERSE: Array<[string, number]> = [['G', 4], ['D', 4], ['Em', 4], ['C', 4], ['G', 4], ['D', 2], ['C', 2], ['D', 4]];
const CHORUS: Array<[string, number]> = [['C', 4], ['D', 4], ['G', 2], ['Em', 6], ['C', 4], ['D', 4], ['G', 8]];
const BRIDGE: Array<[string, number]> = [['Am', 4], ['Bm', 4], ['C', 4], ['D', 4]];
const line = (runs: ReadonlyArray<readonly [string, number]>) => runs.map(([l]) => l).join(' ');

describe('hmmAlign: strict alignment', () => {
  const runs: Array<[string, number]> = [['N', 4], ...VERSE, ...CHORUS, ['N', 3]];
  const truth = expand(runs);
  const scores = synthScores(truth);
  const duration = truth.length * BEAT;
  const beats = truth.map((_, i) => i * BEAT);

  it('recovers the true timing of the true chord sequence, on the beat grid', () => {
    const sheet = parseSheet(`[Verse]\n${line(VERSE)}\n[Chorus]\n${line(CHORUS)}`);
    const a = hmmAlignScores(sheet, scores, { beats, duration });
    expectTrack(a.chords, duration);
    expect(frameAccuracy(a.chords, truth)).toBeGreaterThanOrEqual(0.98);
    for (const e of a.chords) expect(Math.abs(e.time / BEAT - Math.round(e.time / BEAT))).toBeLessThan(1e-6);
    expect(a.mode).toBe('strict');
    expect(a.matches).toBe(true);
    expect(a.confidence).toBeGreaterThan(0.85);
    // Count-in and tail are "N" (the filler keeps the automatic decoding, which is N on drums).
    expect(a.chords[0]).toMatchObject({ time: 0, chord: 'N' });
    expect(a.chords[1]).toMatchObject({ time: 4 * BEAT, chord: 'G' });
  });

  it('uses bar-notation beat hints to place a change between two identical chords', () => {
    // "C" for 6 beats then "C" for 2 (the audio can't tell them apart), then G.
    const t = expand([['C', 6], ['C', 2], ['G', 4]]);
    const s = synthScores(t, { seed: 3 });
    const withHints = hmmAlignScores(parseSheet('| C . . . . . C . | G . . . |'), s, { duration: t.length * BEAT });
    expect(withHints.chords.map((e) => [e.chord, e.duration])).toEqual([
      ['C', 3],
      ['C', 1],
      ['G', 2],
    ]);
    // Without hints the two Cs share the 8 beats evenly.
    const plain = hmmAlignScores(parseSheet('C C G'), s, { duration: t.length * BEAT });
    expect(plain.chords.map((e) => [e.chord, e.duration])).toEqual([
      ['C', 2],
      ['C', 2],
      ['G', 2],
    ]);
  });

  it('keeps silence as N and maps frame times to song time', () => {
    const t = expand([['', 4], ['A', 4], ['', 2], ['E', 4], ['', 2]]);
    const s = synthScores(t, { seed: 5 });
    const a = hmmAlignScores(parseSheet('A E'), s, { toSongTime: (x) => x * 2 });
    expect(a.chords.map((e) => e.chord)).toEqual(['N', 'A', 'N', 'E', 'N']);
    expect(a.chords[1].time).toBeCloseTo(4); // frame 4 starts at 2 s of audio = 4 s of song
    expectTrack(a.chords, t.length * BEAT * 2);
  });

  it('copes with an empty sheet and with no frames', () => {
    const empty = hmmAlignScores(parseSheet(''), scores, { duration });
    expect(empty.chords).toEqual([{ time: 0, duration, chord: 'N' }]);
    expect(empty.matches).toBe(false);
    const none = hmmAlignScores(parseSheet('C G'), { ...scores, frames: [], logLik: new Float32Array(0) }, { duration: 10 });
    expect(none.chords).toEqual([{ time: 0, duration: 10, chord: 'N' }]);
  });

  it('can write N instead of the automatic chords where the sheet does not apply', () => {
    const t = expand([['F', 4], ['A', 4], ...VERSE]); // an intro the sheet leaves out
    const s = synthScores(t, { seed: 9 });
    const auto = hmmAlignScores(parseSheet(line(VERSE)), s, {});
    const none = hmmAlignScores(parseSheet(line(VERSE)), s, { fillerLabels: 'none' });
    expect(auto.chords.slice(0, 3).map((e) => [e.chord, e.time])).toEqual([
      ['F', 0],
      ['A', 2],
      ['G', 4],
    ]);
    expect(none.chords.slice(0, 2).map((e) => [e.chord, e.time])).toEqual([
      ['N', 0],
      ['G', 4],
    ]);
  });
});

describe('hmmAlign: robustness', () => {
  const order = [VERSE, CHORUS, VERSE, CHORUS, BRIDGE, CHORUS];
  const truth = expand([['N', 4], ...order.flat(), ['N', 2]]);
  const scores = synthScores(truth, { seed: 2, noise: 0.35 });
  const onceSheet = parseSheet(`[Verse]\n${line(VERSE)}\n[Chorus]\n${line(CHORUS)}\n[Bridge]\n${line(BRIDGE)}`);

  it('section-aware mode matches a sheet that lists each section once', () => {
    const a = hmmAlignScores(onceSheet, scores, { fillerLabels: 'none' });
    expect(a.mode).toBe('sections');
    expect(a.jumps).toBe(2); // Chorus → Verse, Bridge → Chorus (Verse → Chorus → Bridge follow the sheet)
    expect(frameAccuracy(a.chords, truth)).toBeGreaterThanOrEqual(0.95);
    expect(a.matches).toBe(true);
    const strict = hmmAlignScores(onceSheet, scores, { mode: 'strict', fillerLabels: 'none' });
    expect(frameAccuracy(strict.chords, truth)).toBeLessThan(0.7);
  });

  it('prefers strict when the sheet spells the song out', () => {
    const full = parseSheet(order.map((s, i) => `[S${i}]\n${line(s)}`).join('\n'));
    const a = hmmAlignScores(full, scores, {});
    expect(a.mode).toBe('strict');
    expect(frameAccuracy(a.chords, truth)).toBeGreaterThanOrEqual(0.97);
  });

  it('suggests the transposition that fixes a capo / key mistake', () => {
    const shifted = parseSheet(`[Verse]\n${VERSE.map(([l]) => transposeLabel(l, 3)).join(' ')}\n[Chorus]\n${CHORUS.map(([l]) => transposeLabel(l, 3)).join(' ')}\n[Bridge]\n${BRIDGE.map(([l]) => transposeLabel(l, 3)).join(' ')}`);
    const a = hmmAlignScores(shifted, scores, {});
    expect(a.matches).toBe(false);
    expect(a.suggestion).toMatchObject({ semitones: -3, matches: true });
    const fixed = hmmAlignTransposed(shifted, scores, -3, { fillerLabels: 'none' });
    expect(fixed.transpose).toBe(-3);
    expect(frameAccuracy(fixed.chords, truth)).toBeGreaterThanOrEqual(0.95);
  });

  it('flags a sheet of another song', () => {
    const other = parseSheet('[Verse]\nF# C#7 F# B\nF# C#7 B C#7\n[Chorus]\nD#m G#m C#7 F#');
    const a = hmmAlignScores(other, scores, { transposeSearch: 'never' });
    expect(a.matches).toBe(false);
    expect(a.confidence).toBeLessThan(0.5);
  });

  it('aligns a 4-minute song quickly', () => {
    // 4 minutes at 120 bpm = 480 beats; a sheet of 5 sections listed once (the song repeats them).
    const sections = [VERSE, CHORUS, BRIDGE, VERSE.map(([l, b]) => [transposeLabel(l, 2), b] as [string, number]), CHORUS.map(([l, b]) => [transposeLabel(l, 2), b] as [string, number])];
    const song: Array<[string, number]> = [['N', 8]];
    while (song.reduce((s, [, b]) => s + b, 0) < 470) for (const i of [0, 1, 0, 1, 2, 3, 4]) song.push(...sections[i]);
    const t = expand(song).slice(0, 480);
    const s = synthScores(t, { seed: 4 });
    const sheet = parseSheet(sections.map((x, i) => `[Part ${i + 1}]\n${line(x)}`).join('\n'));
    const t0 = performance.now();
    const a = hmmAlignScores(sheet, s, {});
    const ms = performance.now() - t0;
    const t1 = performance.now();
    hmmAlignScores(sheet, s, { transposeSearch: 'always' });
    const msAll = performance.now() - t1;
    // The whole song written out (every chord of every pass).
    const full = parseSheet(`[Song]\n${line(song)}`);
    const t2 = performance.now();
    const b = hmmAlignScores(full, s, {});
    const msFull = performance.now() - t2;
    console.info(
      `hmmAlign 4-min song (480 beats): ${sheet.sequence.length}-chord sheet (sections once) ${ms.toFixed(0)} ms, with the 12-key search ${msAll.toFixed(0)} ms; ` +
        `${full.sequence.length}-chord sheet (whole song) ${msFull.toFixed(0)} ms`,
    );
    expect(frameAccuracy(a.chords, t)).toBeGreaterThanOrEqual(0.95);
    expect(frameAccuracy(b.chords, t)).toBeGreaterThanOrEqual(0.95);
    expect(ms).toBeLessThan(1500);
    expect(msFull).toBeLessThan(3000);
    expect(msAll).toBeLessThan(8000);
  });
});
