import { describe, expect, it } from 'vitest';
import { eventsToSegments, parseEvalLabel, parseLab, wcsr } from './evalMetrics';
import { decodeWav, encodeWav16 } from './wav';
import { aggregate, beatGrid, fixedGrid } from './beatSync';
import { EVAL_SUITE, parseSynthChord, renderEvalCase } from './evalSynth';

describe('evalMetrics', () => {
  it('parses app, flat, slash and Harte labels', () => {
    expect(parseEvalLabel('C')).toEqual({ root: 0, triad: 'maj', seventh: 'maj' });
    expect(parseEvalLabel('Bb7')).toEqual({ root: 10, triad: 'maj', seventh: '7' });
    expect(parseEvalLabel('F#m7')).toEqual({ root: 6, triad: 'min', seventh: 'm7' });
    expect(parseEvalLabel('A:min7')).toEqual({ root: 9, triad: 'min', seventh: 'm7' });
    expect(parseEvalLabel('C:maj/3')).toEqual({ root: 0, triad: 'maj', seventh: 'maj' });
    expect(parseEvalLabel('F/A')).toEqual({ root: 5, triad: 'maj', seventh: 'maj' });
    expect(parseEvalLabel('G:9')).toEqual({ root: 7, triad: 'maj', seventh: '7' });
    expect(parseEvalLabel('Eb:maj7')).toEqual({ root: 3, triad: 'maj', seventh: 'maj7' });
    expect(parseEvalLabel('D:sus4')).toEqual({ root: 2, triad: null, seventh: null });
    expect(parseEvalLabel('B:dim')).toEqual({ root: 11, triad: null, seventh: null });
    expect(parseEvalLabel('N')).toEqual({ root: -1, triad: null, seventh: null });
    expect(parseEvalLabel('X')).toBeNull();
  });

  it('computes time-weighted recall per vocabulary, excluding unmappable reference time', () => {
    const ref = [
      { start: 0, end: 1, label: 'N' },
      { start: 1, end: 3, label: 'C:maj' },
      { start: 3, end: 5, label: 'G:7' },
      { start: 5, end: 6, label: 'D:sus4' },
    ];
    const est = eventsToSegments([
      { time: 1, duration: 2, chord: 'C' },
      { time: 3, duration: 1, chord: 'G' },
      { time: 4, duration: 2, chord: 'G7' },
    ]);
    const w = wcsr(ref, est);
    // root: N ok (1) + C (2) + G (2) + sus4 root D vs G7 wrong (0) = 5/6
    expect(w.root).toBeCloseTo(5 / 6, 2);
    // majmin excludes the sus4 second: 5/5
    expect(w.majmin).toBeCloseTo(1, 2);
    // sevenths: N + C + G7 for 1 of 2 s = 4/5
    expect(w.sevenths).toBeCloseTo(4 / 5, 2);
  });

  it('parses .lab files', () => {
    expect(parseLab('# comment\n0.0 1.5 N\n1.5\t3.25\tA:min7\n\nbad line\n3.25 3.0 C\n')).toEqual([
      { start: 0, end: 1.5, label: 'N' },
      { start: 1.5, end: 3.25, label: 'A:min7' },
    ]);
  });
});

describe('wav', () => {
  it('round-trips 16-bit PCM and averages channels', () => {
    const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.5);
    const dec = decodeWav(encodeWav16(x, 22050));
    expect(dec.sampleRate).toBe(22050);
    expect(dec.samples.length).toBe(1000);
    for (let i = 0; i < 1000; i += 97) expect(dec.samples[i]).toBeCloseTo(x[i], 3);
    // Hand-built stereo 16-bit file: L = 0.5, R = -0.25 -> mono 0.125.
    const st = encodeWav16(new Float32Array(4), 8000);
    const dv = new DataView(st.buffer);
    dv.setUint16(22, 2, true); // channels
    dv.setUint16(32, 4, true); // block align
    dv.setInt16(44, 16384, true);
    dv.setInt16(46, -8192, true);
    const m = decodeWav(st);
    expect(m.channels).toBe(2);
    expect(m.samples[0]).toBeCloseTo(0.125, 3);
    expect(() => decodeWav(new Uint8Array(20))).toThrow();
  });
});

describe('beatSync', () => {
  it('builds a grid over [0, duration] from beats, filling gaps and the ends', () => {
    const g = beatGrid([1, 1.5, 2, 3.5, 4], 5);
    expect(g[0]).toBe(0);
    expect(g[g.length - 1]).toBe(5);
    for (let i = 1; i < g.length; i++) expect(g[i]).toBeGreaterThan(g[i - 1]);
    expect(g).toEqual(expect.arrayContaining([1, 1.5, 2, 2.5, 3, 3.5, 4]));
    const half = beatGrid([1, 1.5, 2, 2.5], 3, 2);
    expect(half).toEqual(expect.arrayContaining([1.25, 1.5, 1.75]));
    expect(fixedGrid(1, 0.25)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it('aggregates frames by median (a one-frame transient is ignored)', () => {
    const nFrames = 10;
    const treble = new Float32Array(nFrames * 12);
    for (let i = 0; i < nFrames; i++) treble[i * 12] = 1;
    treble[3 * 12 + 5] = 10; // transient in frame 3
    const bass = new Float32Array(nFrames * 12);
    const rms = new Float32Array(nFrames).fill(0.1);
    const a = aggregate([0, 0.5, 1], 0.1, treble, bass, rms);
    expect(a.treble[0]).toBe(1);
    expect(a.treble[5]).toBe(0);
    expect(a.rms[0]).toBeCloseTo(0.1, 6);
  });
});

describe('evalSynth', () => {
  it('parses synth chords with slash bass', () => {
    expect(parseSynthChord('D/F#')).toMatchObject({ root: 2, bass: 6, intervals: [0, 4, 7] });
    expect(parseSynthChord('Gm7')).toMatchObject({ root: 7, bass: 7, intervals: [0, 3, 7, 10], minor: true });
    expect(() => parseSynthChord('Cdim')).toThrow();
  });

  it('renders deterministic, normalised audio with contiguous ground truth', () => {
    const c = EVAL_SUITE.find((x) => x.id.startsWith('doowop'))!;
    const a = renderEvalCase(c, 22050);
    const b = renderEvalCase(c, 22050);
    expect(a.samples.length).toBe(b.samples.length);
    for (let i = 0; i < a.samples.length; i += 5003) expect(a.samples[i]).toBe(b.samples[i]);
    let peak = 0;
    for (const v of a.samples) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeGreaterThan(0.5);
    expect(peak).toBeLessThanOrEqual(1);
    expect(a.truth[0].label).toBe('N');
    for (let i = 1; i < a.truth.length; i++) expect(a.truth[i].start).toBeCloseTo(a.truth[i - 1].end, 9);
    expect(a.truth[a.truth.length - 1].end).toBeCloseTo(a.duration, 9);
  });
});
