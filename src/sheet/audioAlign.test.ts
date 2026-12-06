import { describe, expect, it, vi } from 'vitest';
import type { RawAnalysis } from '../analysis/client';
import type { Chart, ChordEvent, SongRecord } from '../types';
import { synthScores, SYNTH_BEAT } from './alignEvalSongs';
import { naiveAlignChords } from './align';
import { createSongAligner, describeOutcome, type SongAlignerDeps } from './audioAlign';
import { parseSheet } from './parseSheet';

const lv = { difficulty: 'pro' as const, chords: [], strums: [] };
const LABELS = ['N', 'N', ...Array<string>(4).fill('G'), ...Array<string>(4).fill('D'), ...Array<string>(4).fill('Em'), ...Array<string>(4).fill('C'), 'N'];
const DURATION = LABELS.length * SYNTH_BEAT;
const BEATS = LABELS.map((_, i) => i * SYNTH_BEAT);

function chart(): Chart {
  const chords: ChordEvent[] = [{ time: 0, duration: DURATION, chord: 'G' }];
  return { chords, beat: { bpm: 120, beats: BEATS, confidence: 0.9 }, duration: DURATION, levels: { beginner: lv, advanced: lv, pro: lv }, version: 2 };
}

function song(over: Partial<SongRecord> = {}): SongRecord {
  return { id: 'abc', source: 'file', title: 'Test', chart: chart(), audio: new Blob([new Uint8Array(16)]), createdAt: 0, best: {}, ...over };
}

function deps(over: Partial<SongAlignerDeps> = {}) {
  const raw: RawAnalysis = { chords: [], beat: chart().beat, duration: DURATION, version: 2, scores: synthScores(LABELS) };
  const d = {
    decode: vi.fn(async () => ({ samples: new Float32Array(8), sampleRate: 44100 })),
    analyze: vi.fn(async (_i: unknown, onProgress?: (p: { stage: 'chords'; progress: number }) => void) => {
      onProgress?.({ stage: 'chords', progress: 0.5 });
      return raw;
    }),
    supported: () => true,
    ...over,
  };
  return d;
}

const SHEET = parseSheet('G D Em C');

describe('createSongAligner', () => {
  it('listens to stored audio once per song and aligns with the HMM', async () => {
    const d = deps();
    const aligner = createSongAligner(d);
    const s = song();
    expect(aligner.availability(s)).toEqual({ audio: true });
    expect(aligner.isReady(s)).toBe(false);
    const progress: number[] = [];
    const out = await aligner.align(SHEET, s, { onProgress: (p) => progress.push(p.progress) });
    expect(out.method).toBe('audio');
    expect(out.alignment?.matches).toBe(true);
    expect(out.chords.map((c) => [c.chord, c.time])).toEqual([
      ['N', 0],
      ['G', 1],
      ['D', 3],
      ['Em', 5],
      ['C', 7],
      ['N', 9],
    ]);
    expect(progress).toEqual([0.5]);
    expect(d.analyze).toHaveBeenCalledWith(expect.anything(), expect.any(Function), expect.objectContaining({ includeScores: true }));
    expect(describeOutcome(out)).toMatch(/Lined up with the recording/);
    // Cached: no second analysis, and a transposed re-alignment is instant.
    expect(aligner.isReady(s)).toBe(true);
    const shifted = await aligner.align(parseSheet('A E F#m D'), s, { transpose: -2 });
    expect(shifted.alignment?.transpose).toBe(-2);
    expect(shifted.chords.filter((c) => c.chord !== 'N').map((c) => c.chord)).toEqual(['G', 'D', 'Em', 'C']);
    expect(d.analyze).toHaveBeenCalledTimes(1);
    expect(d.decode).toHaveBeenCalledTimes(1);
  });

  it('flags a sheet that does not fit and suggests the transposition', async () => {
    const aligner = createSongAligner(deps());
    const out = await aligner.align(parseSheet('A E F#m D'), song());
    expect(out.alignment?.matches).toBe(false);
    expect(out.alignment?.suggestion).toMatchObject({ semitones: -2, matches: true });
  });

  it('falls back to the even spread for YouTube songs and songs without audio', async () => {
    const d = deps();
    const aligner = createSongAligner(d);
    for (const [s, reason] of [
      [song({ source: 'youtube', id: 'yt:x', audio: undefined }), 'youtube'],
      [song({ audio: undefined }), 'no-audio'],
    ] as const) {
      expect(aligner.availability(s)).toEqual({ audio: false, reason });
      const out = await aligner.align(SHEET, s);
      expect(out).toMatchObject({ method: 'estimate', reason });
      expect(out.chords).toEqual(naiveAlignChords(SHEET.sequence, s.chart));
      expect(describeOutcome(out)).toMatch(reason === 'youtube' ? /use Rescan/ : /isn't stored/);
    }
    expect(d.analyze).not.toHaveBeenCalled();
  });

  it('falls back when the browser cannot analyse or the analysis fails', async () => {
    const unsupported = createSongAligner(deps({ supported: () => false }));
    expect((await unsupported.align(SHEET, song())).reason).toBe('unsupported');
    const failing = createSongAligner(deps({ analyze: vi.fn(async () => Promise.reject(new Error('boom'))) }));
    expect(await failing.align(SHEET, song())).toMatchObject({ method: 'estimate', reason: 'failed', error: 'boom' });
  });

  it('passes an abort through', async () => {
    const ac = new AbortController();
    const aligner = createSongAligner(
      deps({
        analyze: vi.fn(async () => {
          ac.abort();
          throw Object.assign(new Error('Analysis aborted'), { name: 'AbortError' });
        }),
      }),
    );
    await expect(aligner.align(SHEET, song(), { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(aligner.isReady(song())).toBe(false);
  });
});
