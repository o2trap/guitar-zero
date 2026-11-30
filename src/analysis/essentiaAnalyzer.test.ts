import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { AnalysisProgress, ChordEvent } from '../types';
import type { EssentiaInstance, EssentiaWASMModule } from './essentiaTypes';
import { ANALYSIS_VERSION, analyzeRaw, analyzeSamples } from './essentiaAnalyzer';
import { clickTrack, strummedProgression } from './testSynth';

let essentia: EssentiaInstance;
let wasm: EssentiaWASMModule;

beforeAll(() => {
  wasm = essentiaPkg.EssentiaWASM as EssentiaWASMModule;
  essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
});

const chordsOnly = (events: ChordEvent[]) => events.filter((e) => e.chord !== 'N');

function expectWellFormed(events: ChordEvent[], duration: number) {
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    expect(e.duration).toBeGreaterThan(0);
    expect(e.time).toBeGreaterThanOrEqual(0);
    expect(e.time + e.duration).toBeLessThanOrEqual(duration + 1e-6);
    if (i > 0) expect(e.time).toBeGreaterThanOrEqual(events[i - 1].time + events[i - 1].duration - 1e-9);
  }
}

describe('analyzeSamples (synthetic audio)', () => {
  it('detects C-G-Am-F with boundaries within 0.25 s', () => {
    const sr = 44100;
    const x = strummedProgression(['C', 'G', 'Am', 'F'], { sampleRate: sr, chordSeconds: 2, noise: 0.02 });
    const progress: AnalysisProgress[] = [];
    const chart = analyzeSamples(essentia, wasm, x, sr, (p) => progress.push(p));

    expect(chart.version).toBe(ANALYSIS_VERSION);
    expect(chart.duration).toBeCloseTo(8, 5);
    expectWellFormed(chart.chords, chart.duration);

    const evs = chordsOnly(chart.chords);
    expect(evs.map((e) => e.chord)).toEqual(['C', 'G', 'Am', 'F']);
    [2, 4, 6].forEach((t, i) => expect(Math.abs(evs[i + 1].time - t)).toBeLessThanOrEqual(0.25));
    for (const e of evs) {
      expect(e.strength).toBeGreaterThan(0);
      expect(e.strength).toBeLessThanOrEqual(1);
    }

    // All three levels are filled. (Beginner merges these 1-bar chords: it wants ~2 bars apart.)
    for (const d of ['beginner', 'advanced', 'pro'] as const) {
      const lvl = chart.levels[d];
      expect(lvl.difficulty).toBe(d);
      expect(lvl.strums.length).toBeGreaterThan(0);
      expect(lvl.strums[0]).toMatchObject({ chord: lvl.chords[0].chord, isChange: true });
    }
    expect(chart.levels.pro.chords.map((e) => e.chord)).toEqual(['C', 'G', 'Am', 'F']);
    expect(chart.levels.advanced.chords.map((e) => e.chord)).toEqual(['C', 'G', 'Am', 'F']);
    expect(chart.levels.beginner.chords.length).toBeLessThanOrEqual(2);
    expect(chart.levels.beginner.strums.length).toBeLessThanOrEqual(chart.levels.advanced.strums.length);
    expect(chart.levels.advanced.strums.length).toBeLessThanOrEqual(chart.levels.pro.strums.length);

    // Progress: overall fraction, monotonic, ends with done = 1.
    expect(progress.length).toBeGreaterThan(3);
    for (let i = 1; i < progress.length; i++) expect(progress[i].progress).toBeGreaterThanOrEqual(progress[i - 1].progress);
    expect(progress[progress.length - 1]).toEqual({ stage: 'done', progress: 1 });
    const stages = new Set(progress.map((p) => p.stage));
    for (const s of ['decode', 'beats', 'chroma', 'chords', 'done']) expect(stages.has(s as AnalysisProgress['stage'])).toBe(true);
  });

  it('detects sharp chords (F#m -> D -> A# -> C#m)', () => {
    const x = strummedProgression(['F#m', 'D', 'A#', 'C#m'], { chordSeconds: 2, seed: 3 });
    const chart = analyzeSamples(essentia, wasm, x, 44100);
    const evs = chordsOnly(chart.chords);
    expect(evs.map((e) => e.chord)).toEqual(['F#m', 'D', 'A#', 'C#m']);
    [2, 4, 6].forEach((t, i) => expect(Math.abs(evs[i + 1].time - t)).toBeLessThanOrEqual(0.25));
  });

  it('resamples 48 kHz input and reports song time in seconds of the original', () => {
    const sr = 48000;
    const x = strummedProgression(['G', 'Em', 'C', 'D'], { sampleRate: sr, chordSeconds: 2, seed: 5 });
    const chart = analyzeSamples(essentia, wasm, x, sr);
    expect(chart.duration).toBeCloseTo(8, 5);
    const evs = chordsOnly(chart.chords);
    expect(evs.map((e) => e.chord)).toEqual(['G', 'Em', 'C', 'D']);
    [2, 4, 6].forEach((t, i) => expect(Math.abs(evs[i + 1].time - t)).toBeLessThanOrEqual(0.25));
  });

  it('finds a sane tempo on a click track (128 bpm +-3)', () => {
    const x = clickTrack(128, 20);
    const chart = analyzeSamples(essentia, wasm, x, 44100);
    expect(Math.abs(chart.beat.bpm - 128)).toBeLessThanOrEqual(3);
    expect(chart.beat.confidence).toBeGreaterThan(0);
    expect(chart.beat.confidence).toBeLessThanOrEqual(1);
    expect(chart.beat.beats.length).toBeGreaterThan(30);
    const ibis = chart.beat.beats.slice(1).map((b, i) => b - chart.beat.beats[i]).sort((a, b) => a - b);
    expect(ibis[ibis.length >> 1]).toBeCloseTo(60 / 128, 1);
    // Click track has no harmony worth charting beyond noise; silence between clicks is fine.
    expectWellFormed(chart.chords, chart.duration);
  });

  it('labels silence as N and handles very short input', () => {
    const sr = 44100;
    const tone = strummedProgression(['C'], { chordSeconds: 2 });
    const x = new Float32Array(sr * 5);
    x.set(tone, sr * 2); // 2 s silence, 2 s C, 1 s silence
    const chart = analyzeSamples(essentia, wasm, x, sr);
    expectWellFormed(chart.chords, chart.duration);
    expect(chart.chords[0].chord).toBe('N');
    const c = chordsOnly(chart.chords);
    expect(c.map((e) => e.chord)).toEqual(['C']);
    expect(Math.abs(c[0].time - 2)).toBeLessThanOrEqual(0.25);

    const tiny = analyzeSamples(essentia, wasm, new Float32Array(1000), sr);
    expect(tiny.chords).toEqual([]);
    expect(tiny.levels.pro).toEqual({ difficulty: 'pro', chords: [], strums: [] });
    expect(tiny.beat.confidence).toBe(0);
  });

  it('includeScores: per-frame emission log-likelihoods + key, only on request', () => {
    const x = strummedProgression(['G', 'Em', 'C', 'D'], { chordSeconds: 2, seed: 9 });
    expect(analyzeRaw(essentia, wasm, x, 44100).scores).toBeUndefined();
    const raw = analyzeRaw(essentia, wasm, x, 44100, undefined, { includeScores: true });
    const s = raw.scores!;
    expect(s.vocab[0]).toBe('N');
    expect(s.vocab).toHaveLength(61);
    expect(s.vocab).toEqual(expect.arrayContaining(['G', 'Em', 'C7', 'F#maj7', 'A#m7']));
    expect(s.logLik).toBeInstanceOf(Float32Array);
    expect(s.logLik.length).toBe(s.frames.length * s.vocab.length);
    expect(s.frames[0].start).toBe(0);
    expect(s.frames[s.frames.length - 1].end).toBeCloseTo(raw.duration, 6);
    for (let i = 1; i < s.frames.length; i++) expect(s.frames[i].start).toBeCloseTo(s.frames[i - 1].end, 9);
    expect(s.timeScale).toBe(1);
    expect(s.key).toMatchObject({ tonic: 7, minor: false }); // G major
    // The best label of a frame in the middle of the Em bar is Em.
    const f = s.frames.findIndex((fr) => fr.start <= 3 && fr.end > 3);
    const row = Array.from(s.logLik.subarray(f * s.vocab.length, (f + 1) * s.vocab.length));
    expect(s.vocab[row.indexOf(Math.max(...row))]).toBe('Em');
  });

  it("engine 'legacy' still runs the version-1 pipeline (maj/min labels)", () => {
    const x = strummedProgression(['C', 'G', 'Am', 'F'], { chordSeconds: 2, noise: 0.02 });
    const raw = analyzeRaw(essentia, wasm, x, 44100, undefined, { engine: 'legacy' });
    expect(chordsOnly(raw.chords).map((e) => e.chord)).toEqual(['C', 'G', 'Am', 'F']);
  });

  it('timeScale 2: 2x-speed audio (same pitch) keeps chords, reports audio seconds, tempo in range', () => {
    // A song with 2 s chords and strums every 0.5 s, captured at 2x: 1 s chords, strums every 0.25 s.
    const sr = 44100;
    const x = strummedProgression(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'], {
      sampleRate: sr,
      chordSeconds: 1,
      strumRate: 4,
      noise: 0.02,
    });
    const raw = analyzeRaw(essentia, wasm, x, sr, undefined, { timeScale: 2 });
    expect(raw).not.toHaveProperty('levels');
    expect(raw.duration).toBeCloseTo(8, 5);
    expectWellFormed(raw.chords, raw.duration);
    const evs = chordsOnly(raw.chords);
    expect(evs.map((e) => e.chord)).toEqual(['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F']);
    // Boundaries within 0.25 s of SONG time = 0.125 s of audio.
    for (let i = 1; i < evs.length; i++) expect(Math.abs(evs[i].time - i)).toBeLessThanOrEqual(0.125);
    // Beats are in audio seconds: song tempo is 120 bpm (strums every 0.5 s) -> 240 bpm of audio,
    // or an octave of it.
    const ibi = raw.beat.beats.slice(1).map((b, i) => b - raw.beat.beats[i]).sort((a, b) => a - b)[raw.beat.beats.length >> 1];
    expect([0.125, 0.25, 0.5].some((v) => Math.abs(ibi - v) < 0.03)).toBe(true);
  });
});
