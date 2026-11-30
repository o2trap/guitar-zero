import { describe, expect, it } from 'vitest';
import { resample, resampleLinear } from './resample';

function sine(freq: number, sr: number, seconds: number, phase = 0): Float32Array {
  const x = new Float32Array(Math.round(sr * seconds));
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * freq * (i / sr) + phase);
  return x;
}

/** Max abs error vs the ideal sine, ignoring edges. */
function maxErr(y: Float32Array, freq: number, sr: number, margin = 200): number {
  let m = 0;
  for (let i = margin; i < y.length - margin; i++) m = Math.max(m, Math.abs(y[i] - Math.sin(2 * Math.PI * freq * (i / sr))));
  return m;
}

function rms(y: Float32Array, margin = 200): number {
  let s = 0;
  for (let i = margin; i < y.length - margin; i++) s += y[i] * y[i];
  return Math.sqrt(s / (y.length - 2 * margin));
}

describe('resample', () => {
  it('returns the input when rates match', () => {
    const x = sine(440, 44100, 0.1);
    expect(resample(x, 44100, 44100)).toBe(x);
    expect(resampleLinear(x, 44100, 44100)).toBe(x);
  });

  it('48 kHz -> 44.1 kHz preserves a 1 kHz sine', () => {
    const y = resample(sine(1000, 48000, 0.5), 48000, 44100);
    expect(y.length).toBe(22050);
    expect(maxErr(y, 1000, 44100)).toBeLessThan(2e-3);
  });

  it('22.05 kHz -> 44.1 kHz preserves a 3 kHz sine', () => {
    const y = resample(sine(3000, 22050, 0.5), 22050, 44100);
    expect(y.length).toBe(22050);
    expect(maxErr(y, 3000, 44100)).toBeLessThan(5e-3);
  });

  it('96 kHz -> 44.1 kHz removes content above the new Nyquist instead of aliasing it', () => {
    const y = resample(sine(30000, 96000, 0.5), 96000, 44100);
    expect(rms(y)).toBeLessThan(0.01); // vs 0.707 for a full-scale sine
    const linear = resampleLinear(sine(30000, 96000, 0.5), 96000, 44100);
    expect(rms(linear)).toBeGreaterThan(0.1); // linear interpolation aliases it
  });

  it('linear resampler is reasonable for low frequencies', () => {
    const y = resampleLinear(sine(200, 48000, 0.5), 48000, 44100);
    expect(maxErr(y, 200, 44100)).toBeLessThan(1e-3);
  });

  it('handles empty input and rejects bad rates', () => {
    expect(resample(new Float32Array(0), 48000, 44100).length).toBe(0);
    expect(() => resample(new Float32Array(10), 0, 44100)).toThrow(RangeError);
  });
});
