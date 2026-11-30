import { describe, expect, it } from 'vitest';
import { MIN_CHORD_SECONDS, chromaProfile, decodeFrameChords, tonalSalience } from './frameDecoder';
import type { DecodeInput } from './chordModel';

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** One frame per spec entry (0.5 s each), chord notes in the treble, root in the bass. */
function song(chords: string[][]): { input: DecodeInput; bounds: number[] } {
  const n = chords.length;
  const treble = new Float32Array(n * 12);
  const bass = new Float32Array(n * 12);
  const silent = new Uint8Array(n);
  chords.forEach((notes, f) => {
    if (!notes.length) silent[f] = 1;
    for (const x of notes) treble[f * 12 + PC[x]] = 1;
    if (notes.length) bass[f * 12 + PC[notes[0]]] = 1;
  });
  const durations = new Float32Array(n).fill(0.5);
  const salience = tonalSalience(treble, bass, silent);
  return { input: { treble, bass, silent, durations, salience }, bounds: Array.from({ length: n + 1 }, (_, i) => i * 0.5) };
}

describe('frameDecoder', () => {
  it('tonalSalience is chroma energy relative to the median voiced frame', () => {
    const t = new Float32Array(3 * 12);
    const b = new Float32Array(3 * 12);
    t[0] = 1;
    t[12] = 2;
    t[24] = 4;
    expect(Array.from(tonalSalience(t, b, new Uint8Array(3)))).toEqual([0.5, 1, 2]);
  });

  it('chromaProfile weights frames by duration and skips silence', () => {
    const t = new Float32Array(2 * 12);
    t[0] = 1;
    t[12 + 7] = 1;
    const p = chromaProfile(t, new Float32Array(24), Uint8Array.from([0, 1]), Float32Array.from([2, 5]));
    expect(p[0]).toBe(2);
    expect(p[7]).toBe(0);
  });

  it('decodes frames to merged chart events and re-estimates the key from the chords', () => {
    const C = ['C', 'E', 'G'];
    const G = ['G', 'B', 'D'];
    const F = ['F', 'A', 'C'];
    const { input, bounds } = song([C, C, C, C, G, G, G, G, F, F, F, F, C, C, C, C]);
    const r = decodeFrameChords(input, bounds, { tonic: 7, minor: false, strength: 0.5 }, undefined, 8);
    expect(r.chords.map((e) => e.chord)).toEqual(['C', 'G', 'F', 'C']);
    expect(r.chords[1]).toMatchObject({ time: 2, duration: 2 });
    expect(r.key).toMatchObject({ tonic: 0, minor: false });
    expect(r.labels).toHaveLength(16);
    // keyMode 'none' decodes without a prior; 'fixed' keeps the given key.
    expect(decodeFrameChords(input, bounds, { tonic: 7, minor: false, strength: 0.5 }, undefined, 8, { keyMode: 'none' }).key).toBeNull();
    expect(decodeFrameChords(input, bounds, { tonic: 7, minor: false, strength: 0.5 }, undefined, 8, { keyMode: 'fixed' }).key).toMatchObject({ tonic: 7 });
  });

  it('no event is shorter than MIN_CHORD_SECONDS', () => {
    const C = ['C', 'E', 'G'];
    const { input, bounds } = song([C, C, C, C, [], C, C, C]);
    const halfBeats = bounds.map((t) => t / 2); // 0.25 s frames: the silent frame is a 0.25 s blip
    const r = decodeFrameChords(input, halfBeats, null, undefined, 2);
    expect(r.chords.every((e) => e.duration >= MIN_CHORD_SECONDS)).toBe(true);
    expect(r.chords.map((e) => e.chord)).toEqual(['C']);
  });
});
