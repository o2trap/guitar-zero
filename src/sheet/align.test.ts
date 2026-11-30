import { describe, expect, it } from 'vitest';
import type { Chart, ChordEvent } from '../types';
import { naiveAlign, naiveAlignChords } from './align';
import { parseSheet } from './parseSheet';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const lv = { difficulty: 'pro' as const, chords: [], strums: [] };

function chart(chords: ChordEvent[], duration = 20, beats = Array.from({ length: 41 }, (_, i) => i * 0.5)): Chart {
  return { chords, beat: { bpm: 120, beats, confidence: 0.9 }, duration, levels: { beginner: lv, advanced: lv, pro: lv }, version: 1 };
}

// 2 s of silence, then 4 chords of 4 s, then 2 s silence.
const AUTO = [ev(0, 2, 'N'), ev(2, 4, 'C'), ev(6, 4, 'G'), ev(10, 4, 'Am'), ev(14, 4, 'F'), ev(18, 2, 'N')];

function checkTrack(out: ChordEvent[], duration: number) {
  expect(out[0].time).toBe(0);
  for (let i = 1; i < out.length; i++) expect(out[i].time).toBeCloseTo(out[i - 1].time + out[i - 1].duration, 3);
  const last = out[out.length - 1];
  expect(last.time + last.duration).toBeCloseTo(duration, 3);
}

describe('naiveAlign (temporary)', () => {
  it('uses the automatic boundaries exactly when counts match', () => {
    const out = naiveAlignChords(['D', 'A', 'Bm', 'G'], chart(AUTO));
    expect(out).toEqual([ev(0, 2, 'N'), ev(2, 4, 'D'), ev(6, 4, 'A'), ev(10, 4, 'Bm'), ev(14, 4, 'G'), ev(18, 2, 'N')]);
  });

  it('merges automatic blocks when the sheet has fewer chords', () => {
    const out = naiveAlignChords(['D', 'A'], chart(AUTO));
    expect(out.map((c) => c.chord)).toEqual(['N', 'D', 'A', 'N']);
    expect(out[2].time).toBe(10); // on an automatic boundary
    checkTrack(out, 20);
  });

  it('splits on beats when the sheet has more chords, every chord >= 1 beat, in order', () => {
    const seq = ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C', 'D', 'E'];
    const out = naiveAlignChords(seq, chart(AUTO));
    const music = out.slice(1, seq.length + 1); // out[0] is the leading silence
    expect(music.map((c) => c.chord)).toEqual(seq);
    for (const c of music) {
      expect(c.duration).toBeGreaterThanOrEqual(0.5 - 1e-6);
      expect((c.time * 2) % 1).toBeCloseTo(0); // on the beat grid
    }
    checkTrack(out, 20);
  });

  it('handles as many chords as beats, and more chords than beats', () => {
    const seq = Array.from({ length: 32 }, (_, i) => (i % 2 ? 'G' : 'C'));
    const out = naiveAlignChords(seq, chart(AUTO));
    expect(out.slice(1, 33).every((c) => Math.abs(c.duration - 0.5) < 1e-6)).toBe(true);
    const many = Array.from({ length: 50 }, (_, i) => (i % 2 ? 'G' : 'C'));
    const out2 = naiveAlignChords(many, chart(AUTO));
    expect(out2.filter((c) => c.chord !== 'N')).toHaveLength(50);
    checkTrack(out2, 20);
  });

  it('works without a beat grid or automatic chords', () => {
    const out = naiveAlignChords(['C', 'G', 'Am'], chart([], 12, []));
    expect(out.map((c) => c.chord)).toEqual(['C', 'G', 'Am']);
    checkTrack(out, 12);
  });

  it('keeps "N" from the sheet and returns the original track for an empty sheet', () => {
    expect(naiveAlignChords(['C', 'N', 'G'], chart(AUTO)).map((c) => c.chord)).toEqual(['N', 'C', 'N', 'G', 'N']);
    expect(naiveAlignChords([], chart(AUTO))).toEqual(AUTO);
  });

  it('implements the SheetAligner interface end to end', async () => {
    const sheet = parseSheet('[Verse]\nG D Em C');
    const out = await naiveAlign.align(sheet, chart(AUTO));
    expect(out.map((c) => c.chord)).toEqual(['N', 'G', 'D', 'Em', 'C', 'N']);
  });
});
