/**
 * End-to-end in Node: synthesised "mic" audio → the exact block/frame pipeline the AudioWorklet +
 * Worker run (MicAnalyzer) → buildStrum with an expected-chord provider (what micInput does on the
 * main thread) → Strum events with chords and AudioContext times.
 */
import { describe, expect, it } from 'vitest';
import type { ChordLabel } from '../types';
import { MicAnalyzer } from './analyzer';
import { chordMatchOptionsFor } from './chordMatch';
import { addNoise, makeRng, renderStrums, type StrumEvent } from './guitarSynth';
import { runPipeline } from './testHelpers';

const sr = 48000;

/** A little song: 1.2 s of room noise, then 4 bars of quarters and 4 bars of 8ths at 140 bpm. */
function song(seed = 1, wrong: Set<number> = new Set()) {
  const prog = ['G', 'D', 'Em', 'C', 'Am', 'F', 'Bm', 'E'];
  const beat = 60 / 140;
  const chart: StrumEvent[] = [];
  let t = 1.2;
  for (let bar = 0; bar < 8; bar++) {
    const per = bar < 4 ? 4 : 8;
    const step = (4 * beat) / per;
    for (let k = 0; k < per; k++) {
      chart.push({ time: t, chord: prog[bar], direction: per === 8 && k % 2 ? 'up' : 'down', velocity: 0.2 + 0.3 * ((k * 7 + bar) % 5) / 4 });
      t += step;
    }
  }
  // What the player actually strums (wrong chord on some strums).
  const played = chart.map((e, i) => (wrong.has(i) ? { ...e, chord: e.chord === 'G' ? 'C' : 'G' } : e));
  const audio = renderStrums(played, sr, { seed, noiseRms: 0.002, reverb: { mix: 0.2, rt60: 0.8 }, duration: t + 1 });
  return { chart, audio };
}

function chartProvider(chart: StrumEvent[], t0: number) {
  return (ctxTime: number): ChordLabel | null => {
    const t = ctxTime - t0;
    let cur: ChordLabel | null = null;
    for (const e of chart) if (e.time <= t + 0.05) cur = e.chord;
    return cur;
  };
}

describe('MicAnalyzer end-to-end', () => {
  it('reports every strum with the right time (±10 ms) and chord', () => {
    const { chart, audio } = song(3);
    const startFrame = 987654; // the mic starts long after the AudioContext did
    const t0 = startFrame / sr;
    const { strums, analyzer } = runPipeline(audio, sr, { blockSize: 512, startFrame, expected: chartProvider(chart, t0), match: chordMatchOptionsFor('pro') });
    expect(strums).toHaveLength(chart.length);
    let chordRight = 0;
    let ok = 0;
    let maxErr = 0;
    chart.forEach((e, i) => {
      const s = strums[i];
      const err = Math.abs(s.ctxTime - t0 - e.time) * 1000;
      maxErr = Math.max(maxErr, err);
      expect(err, `strum ${i}`).toBeLessThanOrEqual(10);
      if (s.chord === e.chord) chordRight++;
      if (s.chordOk) ok++;
      expect(s.strength).toBeGreaterThan(0);
      expect(s.strength).toBeLessThanOrEqual(1);
    });
    console.log(`[e2e] ${strums.length}/${chart.length} strums, max |err| ${maxErr.toFixed(2)} ms, chord ${chordRight}/${chart.length}, chordOk(pro) ${ok}/${chart.length}`);
    expect(chordRight).toBeGreaterThanOrEqual(chart.length - 1);
    expect(ok).toBeGreaterThanOrEqual(chart.length - 1);
    // (0.5 s of digital silence was appended; the floor may track down to ¼ of the learned value.)
    expect(analyzer.noiseFloor).toBeGreaterThan(0.0004);
    expect(analyzer.noiseFloor).toBeLessThan(0.004);
  });

  it('flags wrong chords with chordOk false', () => {
    const wrong = new Set([2, 9, 20, 33, 40]);
    const { chart, audio } = song(4, wrong);
    const { strums } = runPipeline(audio, sr, { expected: chartProvider(chart, 0), match: chordMatchOptionsFor('advanced') });
    expect(strums).toHaveLength(chart.length);
    strums.forEach((s, i) => expect(s.chordOk, `strum ${i}`).toBe(!wrong.has(i)));
  });

  it('is independent of the block size (128 vs 512 vs 2048 frames)', () => {
    const { audio } = song(5);
    const a = runPipeline(audio, sr, { blockSize: 128, startFrame: 4096 });
    const b = runPipeline(audio, sr, { blockSize: 512, startFrame: 4096 });
    const c = runPipeline(audio, sr, { blockSize: 2048, startFrame: 4096 });
    expect(a.strums.map((s) => s.ctxTime)).toEqual(b.strums.map((s) => s.ctxTime));
    expect(c.strums.map((s) => s.ctxTime)).toEqual(b.strums.map((s) => s.ctxTime));
    expect(a.strums.map((s) => s.chord)).toEqual(c.strums.map((s) => s.chord));
    expect(b.strums.every((s) => s.chordOk === undefined)).toBe(true); // no provider
  });

  it('works at 44.1 kHz', () => {
    const r = 44100;
    const events: StrumEvent[] = [1.5, 2.0, 2.25, 2.5, 3.0].map((time, i) => ({ time, chord: ['A', 'D', 'D', 'E', 'A'][i] }));
    const audio = renderStrums(events, r, { seed: 9, noiseRms: 0.001 });
    const { strums } = runPipeline(audio, r, { startFrame: 333 });
    expect(strums.map((s) => s.chord)).toEqual(['A', 'D', 'D', 'E', 'A']);
    strums.forEach((s, i) => expect(Math.abs(s.ctxTime - 333 / r - events[i].time)).toBeLessThan(0.01));
  });

  it('learns the noise floor in the first second: nothing reported while learning, level() follows the input', () => {
    const events: StrumEvent[] = [{ time: 0.4, chord: 'G' }, { time: 1.6, chord: 'G' }];
    const audio = renderStrums(events, sr, { seed: 2, noiseRms: 0.003, duration: 3 });
    const an = new MicAnalyzer({ sampleRate: sr });
    const seen: number[] = [];
    let maxLevel = 0;
    for (let i = 0; i < audio.length; i += 256) {
      for (const e of an.process(audio.slice(i, i + 256), i)) if (e.type === 'onset') seen.push(e.onset.time);
      maxLevel = Math.max(maxLevel, an.level());
      if (i / sr < 0.9) expect(an.isLearning).toBe(true);
      if (Math.abs(i / sr - 1.1) < 0.003) {
        expect(an.noiseFloor).toBeGreaterThan(0.002);
        expect(an.noiseFloor).toBeLessThan(0.006);
      }
    }
    expect(an.isLearning).toBe(false);
    expect(seen.map((t) => Math.round(t * 10) / 10)).toEqual([1.6]);
    // Floor is clamped, so strumming during learning does not deafen the detector.
    expect(an.noiseFloor).toBeLessThanOrEqual(0.02);
    expect(maxLevel).toBeGreaterThan(0.05);
    expect(an.level()).toBeLessThan(0.05);
  });

  it('survives a gap in the input (dropped blocks) and keeps detecting', () => {
    const events: StrumEvent[] = [1.5, 2.5, 3.5].map((time) => ({ time, chord: 'C' }));
    const audio = renderStrums(events, sr, { seed: 6, noiseRms: 0.001, duration: 4.5 });
    const an = new MicAnalyzer({ sampleRate: sr });
    const times: number[] = [];
    for (let i = 0; i < audio.length; i += 512) {
      if (i > 2.0 * sr && i < 2.2 * sr) continue; // ~200 ms lost
      for (const e of an.process(audio.slice(i, i + 512), i)) if (e.type === 'features') times.push(e.features.ctxTime);
    }
    expect(times.map((t) => Math.round(t * 10) / 10)).toEqual([1.5, 2.5, 3.5]);
  });

  it('silence → no strums; a broadband knock → "N"', () => {
    const quiet = addNoise(new Float32Array(sr * 3), 0.001, 1);
    expect(runPipeline(quiet, sr).strums).toHaveLength(0);

    const knock = addNoise(new Float32Array(sr * 3), 0.001, 2);
    const rng = makeRng(77);
    for (let i = 0; i < 0.15 * sr; i++) knock[Math.round(1.5 * sr) + i] += (rng() * 2 - 1) * 0.3 * Math.exp(-i / (0.03 * sr));
    const { strums } = runPipeline(knock, sr, { expected: () => 'C', match: chordMatchOptionsFor('pro') });
    expect(strums).toHaveLength(1);
    expect(strums[0].chord).toBe('N');
    expect(strums[0].chordOk).toBe(false);
    const lenient = runPipeline(knock, sr, { expected: () => 'C', match: chordMatchOptionsFor('beginner') });
    expect(lenient.strums[0].chordOk).toBeUndefined();
  });

  it('cuts the chroma window before the next strum (pro 16ths do not smear chords)', () => {
    const events: StrumEvent[] = [];
    for (let i = 0; i < 8; i++) events.push({ time: 1.5 + i * 0.125, chord: i < 4 ? 'G' : 'C', direction: i % 2 ? 'up' : 'down' });
    const audio = renderStrums(events, sr, { seed: 12, noiseRms: 0.001 });
    const expected = (t: number) => (t < 1.99 ? 'G' : 'C');
    const { strums, features } = runPipeline(audio, sr, { expected, match: chordMatchOptionsFor('advanced') });
    expect(strums).toHaveLength(8);
    const right = strums.filter((s, i) => s.chord === events[i].chord).length;
    console.log(`[e2e] 16ths at 120 bpm (90 ms chroma windows): best ${right}/8 → ${strums.map((s) => s.chord).join(' ')}`);
    expect(right).toBeGreaterThanOrEqual(7);
    expect(strums.every((s) => s.chordOk === true)).toBe(true);
    features.slice(0, 7).forEach((f) => expect(f.windowMs).toBeLessThan(115));
  });
});
