import { describe, expect, it } from 'vitest';
import { renderStrums, type StrumEvent } from './guitarSynth';
import { OnsetDetector, defaultOnsetOptions, type Onset } from './onset';
import { nearestErrors } from './testHelpers';

/** Frame `audio` like MicAnalyzer does and push through a detector with a known noise floor. */
function detect(audio: Float32Array, sr: number, noiseRms: number, t0 = 0): Onset[] {
  const d = new OnsetDetector({ sampleRate: sr });
  d.setNoiseFloor(noiseRms);
  const { frameSize, hopSize } = defaultOnsetOptions(sr);
  const out: Onset[] = [];
  for (let s = 0; s + frameSize <= audio.length; s += hopSize) {
    const o = d.push(audio.subarray(s, s + frameSize), t0 + s / sr);
    if (o) out.push(o);
  }
  return out;
}

function expectAllWithin(truth: number[], onsets: Onset[], tolMs = 10) {
  const errs = nearestErrors(truth, onsets.map((o) => o.time));
  for (const e of errs) {
    expect(e.err, `strum at ${e.t.toFixed(3)} s`).toBeDefined();
    expect(Math.abs(e.err!), `strum at ${e.t.toFixed(3)} s: ${e.err?.toFixed(2)} ms`).toBeLessThanOrEqual(tolMs);
  }
  return errs.map((e) => Math.abs(e.err!));
}

describe('OnsetDetector', () => {
  for (const sr of [48000, 44100]) {
    it(`8th notes at 140 bpm, down/up, chord changes, quiet strums — all within ±10 ms, no doubles (${sr} Hz)`, () => {
      const chords = ['G', 'Em', 'C', 'D', 'Am', 'F', 'A#', 'C#m'];
      const events: StrumEvent[] = [];
      const eighth = 60 / 140 / 2;
      for (let i = 0; i < 32; i++) {
        events.push({
          time: 0.5 + i * eighth,
          chord: chords[Math.floor(i / 4) % chords.length],
          direction: i % 2 ? 'up' : 'down',
          strings: i % 2 ? 4 : undefined,
          velocity: i % 7 === 3 ? 0.15 : 0.5, // some strums 10 dB quieter
          spreadMs: 10 + ((i * 11) % 31),
        });
      }
      // Isolated very quiet strums (−20 dB).
      events.push({ time: 8.5, chord: 'G', velocity: 0.05 }, { time: 9.5, chord: 'C', velocity: 0.05, direction: 'up' });
      const audio = renderStrums(events, sr, { seed: 21, noiseRms: 0.001, reverb: { mix: 0.2, rt60: 0.7 }, duration: 11 });
      const onsets = detect(audio, sr, 0.001);
      const errs = expectAllWithin(events.map((e) => e.time), onsets);
      expect(onsets.length).toBe(events.length);
      const mean = errs.reduce((a, b) => a + b, 0) / errs.length;
      console.log(`[onset] ${sr} Hz: ${onsets.length}/${events.length} detected, mean |err| ${mean.toFixed(2)} ms, max ${Math.max(...errs).toFixed(2)} ms`);
    });
  }

  it('no false onsets on a long sustained chord (reverb, tremolo-like beating)', () => {
    const sr = 48000;
    const audio = renderStrums([{ time: 0.3, chord: 'E', ringSeconds: 8 }], sr, { seed: 2, duration: 6, reverb: { mix: 0.3, rt60: 1.5 } });
    // 5 Hz ±15 % amplitude wobble, like two slightly detuned strings beating.
    for (let i = 0; i < audio.length; i++) audio[i] *= 1 + 0.15 * Math.sin((2 * Math.PI * 5 * i) / sr);
    const onsets = detect(audio, sr, 0.0005);
    expect(onsets.map((o) => o.time.toFixed(3))).toHaveLength(1);
    expect(Math.abs(onsets[0].time - 0.3)).toBeLessThan(0.01);
  });

  it('palm-muted chops are detected', () => {
    const sr = 48000;
    const times = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75];
    const audio = renderStrums(times.map((t, i) => ({ time: t, chord: 'E', palmMute: true, direction: i % 2 ? 'up' : 'down' })), sr, {
      seed: 4,
      noiseRms: 0.001,
      duration: 2.5,
    });
    const onsets = detect(audio, sr, 0.001);
    expectAllWithin(times, onsets);
    expect(onsets).toHaveLength(times.length);
  });

  it('one onset per strum even when strings are 40 ms apart or a strum is re-hit 50 ms later', () => {
    const sr = 48000;
    const audio = renderStrums(
      [
        { time: 0.5, chord: 'G', spreadMs: 40 },
        { time: 1.0, chord: 'C', direction: 'up', spreadMs: 40 },
        { time: 1.5, chord: 'D' },
        { time: 1.55, chord: 'D', velocity: 0.3 }, // flam: inside the refractory period
      ],
      sr,
      { seed: 6, noiseRms: 0.0005, damp: false, duration: 2.5 },
    );
    const onsets = detect(audio, sr, 0.0005);
    expect(onsets.map((o) => Math.round(o.time * 100) / 100)).toEqual([0.5, 1.0, 1.5]);
  });

  it('ignores strums below the noise gate and reports absolute (frame-time) clock', () => {
    const sr = 48000;
    const audio = renderStrums([{ time: 0.5, chord: 'A', velocity: 0.002 }, { time: 1.5, chord: 'A', velocity: 0.4 }], sr, {
      seed: 8,
      noiseRms: 0.002,
      duration: 2.5,
    });
    const onsets = detect(audio, sr, 0.002, 1234.5);
    expect(onsets).toHaveLength(1);
    expect(Math.abs(onsets[0].time - 1236)).toBeLessThan(0.01);
    expect(onsets[0].strength).toBeGreaterThan(1);
  });

  it('pure noise gives no onsets', () => {
    const sr = 48000;
    const audio = renderStrums([], sr, { seed: 1, noiseRms: 0.01, duration: 5 });
    const d = new OnsetDetector({ sampleRate: sr });
    d.setNoiseFloor(0.01, 0);
    const { frameSize, hopSize } = d.opts;
    let n = 0;
    for (let s = 0; s + frameSize <= audio.length; s += hopSize) if (d.push(audio.subarray(s, s + frameSize), s / sr)) n++;
    expect(n).toBe(0);
  });
});

describe('OnsetDetector — harder material', () => {
  it('pro tempo: 8ths at 180 bpm, strings left ringing (no damping), soft attacks', () => {
    const sr = 48000;
    const eighth = 60 / 180 / 2;
    const chords = ['A', 'E', 'F#m', 'D'];
    const events: StrumEvent[] = Array.from({ length: 24 }, (_, i) => ({
      time: 0.4 + i * eighth,
      chord: chords[Math.floor(i / 4) % 4],
      direction: i % 2 ? ('up' as const) : ('down' as const),
      attackMs: (i * 5) % 12, // 0–11 ms fade-in: thumb / brush strums
      velocity: 0.25 + 0.25 * ((i * 3) % 3) / 2,
    }));
    const audio = renderStrums(events, sr, { seed: 31, noiseRms: 0.002, damp: false, reverb: { mix: 0.25, rt60: 1 } });
    const onsets = detect(audio, sr, 0.002);
    const errs = expectAllWithin(events.map((e) => e.time), onsets);
    expect(onsets.length).toBe(events.length);
    console.log(`[onset] 180 bpm 8ths, let ring, soft attacks: ${onsets.length}/${events.length}, max |err| ${Math.max(...errs).toFixed(2)} ms`);
  });
});
