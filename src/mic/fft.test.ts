import { describe, expect, it } from 'vitest';
import { FFT, hann, nextPowerOfTwo } from './fft';

describe('FFT', () => {
  it('matches a naive DFT', () => {
    const n = 64;
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1) + (i % 5) * 0.1);
    const f = new FFT(n);
    const re = Float64Array.from(x);
    const im = new Float64Array(n);
    f.transform(re, im);
    for (let k = 0; k < n; k++) {
      let r = 0;
      let m = 0;
      for (let t = 0; t < n; t++) {
        r += x[t] * Math.cos((2 * Math.PI * k * t) / n);
        m -= x[t] * Math.sin((2 * Math.PI * k * t) / n);
      }
      expect(re[k]).toBeCloseTo(r, 9);
      expect(im[k]).toBeCloseTo(m, 9);
    }
  });

  it('puts a windowed sine at the right bin', () => {
    const n = 1024;
    const sr = 48000;
    const bin = 37;
    const x = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * bin * i) / n));
    const mag = new FFT(n).magnitude(x, hann(n));
    let best = 0;
    for (let k = 1; k < mag.length; k++) if (mag[k] > mag[best]) best = k;
    expect(best).toBe(bin);
    expect((best * sr) / n).toBeCloseTo(1734.375, 3);
  });

  it('rejects non power-of-two sizes', () => {
    expect(() => new FFT(1000)).toThrow();
    expect(nextPowerOfTwo(1000)).toBe(1024);
    expect(nextPowerOfTwo(1024)).toBe(1024);
  });
});
