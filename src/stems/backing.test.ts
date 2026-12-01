import { describe, expect, it } from 'vitest';
import { backingKey, encodeBacking, encodeWavStereo16, makeBacking, safetyGain } from './backing';
import { decodeWav } from '../analysis/wav';
import { STEM_NAMES, type Stems } from './types';

function fakeStems(n: number): Stems {
  const stems = {} as Stems;
  STEM_NAMES.forEach((s, k) => {
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = 0.01 * (k + 1) * Math.sin(i * 0.01 * (k + 1));
      right[i] = -left[i] * 0.5;
    }
    stems[s] = { left, right };
  });
  return stems;
}

describe('makeBacking', () => {
  it('sums every stem except guitar', () => {
    const stems = fakeStems(1000);
    const b = makeBacking(stems);
    expect(b.sampleRate).toBe(44100);
    for (const i of [0, 17, 999]) {
      const want = STEM_NAMES.filter((s) => s !== 'guitar').reduce((acc, s) => acc + stems[s].left[i], 0);
      expect(b.left[i]).toBeCloseTo(want, 6);
      expect(b.right[i]).toBeCloseTo(-0.5 * want, 6);
    }
  });

  it('can exclude other stems too, and rejects mismatched lengths', () => {
    const stems = fakeStems(10);
    const b = makeBacking(stems, ['guitar', 'vocals']);
    expect(b.left[5]).toBeCloseTo(stems.drums.left[5] + stems.bass.left[5] + stems.other.left[5] + stems.piano.left[5], 6);
    stems.piano = { left: new Float32Array(3), right: new Float32Array(3) };
    expect(() => makeBacking(stems)).toThrow(/different length/);
  });
});

describe('encoding', () => {
  it('writes a valid 16-bit stereo WAV that decodes back', async () => {
    const n = 4410;
    const left = new Float32Array(n).map((_, i) => 0.5 * Math.sin(i / 10));
    const right = new Float32Array(n).map((_, i) => 0.25 * Math.cos(i / 10));
    const blob = encodeWavStereo16({ left, right, sampleRate: 44100 });
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + n * 4);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint16(22, true)).toBe(2);
    expect(dv.getUint32(24, true)).toBe(44100);
    expect(dv.getInt16(44 + 4 * 100, true)).toBe(Math.round(left[100] * 32767));
    expect(dv.getInt16(46 + 4 * 100, true)).toBe(Math.round(right[100] * 32767));
    const dec = decodeWav(bytes);
    expect(dec.sampleRate).toBe(44100);
  });

  it('scales down peaks above full scale instead of clipping', () => {
    const left = Float32Array.from([0, 1.5, -2, 0.1]);
    const right = Float32Array.from([0, 0.5, 0.2, -0.1]);
    expect(safetyGain({ left, right })).toBeCloseTo(0.999 / 2, 6);
    expect(safetyGain({ left: right, right })).toBe(1);
  });

  it('falls back to WAV where WebCodecs is missing (Node)', async () => {
    const blob = await encodeBacking({ left: new Float32Array(100), right: new Float32Array(100), sampleRate: 44100 });
    expect(blob.type).toBe('audio/wav');
    await expect(encodeBacking({ left: new Float32Array(10), right: new Float32Array(10), sampleRate: 44100 }, { format: 'opus' })).rejects.toThrow(/WebCodecs/);
  });

  it('versions the storage key', () => {
    expect(backingKey('abc')).toBe('backing-v1:abc');
  });
});
