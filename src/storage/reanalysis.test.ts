import { describe, expect, it } from 'vitest';
import type { BestScore, Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';
import { applyReanalysis } from './migrate';
import {
  BACKOFF_MS,
  MAX_ATTEMPTS,
  autoEligible,
  classifyOutcome,
  clearFailures,
  entryAfterSuccess,
  estimateSeconds,
  formatEstimate,
  isOldChartBest,
  recordFailure,
  retryState,
  sanitizeMeta,
  upgradeKind,
} from './reanalysis';

const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const level = (difficulty: Difficulty): LevelChart => ({ difficulty, chords: [], strums: [] });
function chart(chords: ChordEvent[], extra: Partial<Chart> = {}): Chart {
  return { chords, beat: { bpm: 120, beats: [0, 0.5], confidence: 1 }, duration: 8, levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') }, version: 1, ...extra };
}
function song(extra: Partial<SongRecord> = {}, c: Chart = chart([ev(0, 8, 'C')])): SongRecord {
  return { id: 's', source: 'file', title: 'S', chart: c, audio: new Blob([new Uint8Array([1])]), createdAt: 1, best: {}, ...extra };
}
const best = (at: number): BestScore => ({ score: 100, accuracy: 0.9, grade: 'A', stars: 4, maxCombo: 9, at });

describe('version detection', () => {
  it('classifies outdated songs by how they can be upgraded', () => {
    expect(upgradeKind(song(), 2)).toBe('file');
    expect(upgradeKind(song({ audio: undefined }), 2)).toBe('chart-only');
    expect(upgradeKind(song({ source: 'youtube', audio: undefined, id: 'yt:abc' }), 2)).toBe('youtube');
    expect(upgradeKind(song(), 1)).toBeNull();
    expect(upgradeKind(song({}, chart([], { version: 3 })), 2)).toBeNull();
    expect(upgradeKind(song({}, { ...chart([]), version: undefined as unknown as number }), 1)).toBe('file');
  });
});

describe('failure back-off', () => {
  it('backs off after each failure and gives up after MAX_ATTEMPTS for this version', () => {
    let e = undefined;
    let now = 1000;
    expect(retryState(e, 2, now)).toEqual({ kind: 'ready' });
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      e = recordFailure(e, 2, now, 'boom');
      expect(e.attempts).toBe(i);
      const st = retryState(e, 2, now);
      expect(st).toEqual({ kind: 'backoff', retryAt: now + BACKOFF_MS[Math.min(i - 1, BACKOFF_MS.length - 1)] });
      expect(autoEligible(song(), e, 2, now)).toBe(false);
      now = (st as { retryAt: number }).retryAt;
      expect(retryState(e, 2, now).kind).toBe('ready');
    }
    e = recordFailure(e, 2, now, 'boom');
    expect(retryState(e, 2, now + 1e12)).toEqual({ kind: 'exhausted' });
    expect(autoEligible(song(), e, 2, now + 1e12)).toBe(false);
  });

  it('a new analysis version starts the counters afresh', () => {
    let e = undefined;
    for (let i = 0; i < MAX_ATTEMPTS; i++) e = recordFailure(e, 2, 0, 'x');
    expect(retryState(e, 2, 0).kind).toBe('exhausted');
    expect(retryState(e, 3, 0).kind).toBe('ready');
    expect(recordFailure(e, 3, 0, 'x').attempts).toBe(1);
  });

  it('clearFailures keeps the UI marks', () => {
    const e = { ...recordFailure(undefined, 2, 0, 'x'), chartReplacedAt: 5 };
    expect(clearFailures(e)).toEqual({ chartReplacedAt: 5 });
    expect(clearFailures(recordFailure(undefined, 2, 0, 'x'))).toBeUndefined();
  });

  it('only outdated songs with stored audio are picked up automatically', () => {
    expect(autoEligible(song(), undefined, 2, 0)).toBe(true);
    expect(autoEligible(song({ audio: undefined }), undefined, 2, 0)).toBe(false);
    expect(autoEligible(song({ source: 'youtube' }), undefined, 2, 0)).toBe(false);
    expect(autoEligible(song({}, chart([], { version: 2 })), undefined, 2, 0)).toBe(false);
  });
});

describe('outcome of a re-analysis', () => {
  const OLD = [ev(0, 4, 'C'), ev(4, 4, 'G')];
  const NEW = [ev(0, 4, 'Cmaj7'), ev(4, 4, 'G7')];

  it('unedited: replaced when the chords changed, same otherwise', () => {
    const before = chart(OLD);
    const after = applyReanalysis(song({}, before), chart(NEW, { version: 2 })).chart;
    expect(classifyOutcome(before, after)).toBe('replaced');
    const again = applyReanalysis(song({}, before), chart(OLD.map((e) => ({ ...e })), { version: 2 })).chart;
    expect(classifyOutcome(before, again)).toBe('same');
  });

  it('replaced → best scores before it are marked "old chart"; later ones are not', () => {
    const before = chart(OLD);
    const after = applyReanalysis(song({}, before), chart(NEW, { version: 2 })).chart;
    const entry = entryAfterSuccess(recordFailure(undefined, 2, 0, 'x'), before, after, 'replaced', 500);
    expect(entry).toEqual({ chartReplacedAt: 500 });
    expect(isOldChartBest(best(499), entry)).toBe(true);
    expect(isOldChartBest(best(501), entry)).toBe(false);
    expect(isOldChartBest(undefined, entry)).toBe(false);
    expect(isOldChartBest(best(1), undefined)).toBe(false);
  });

  it('edited → review only when the automatic chords really changed', () => {
    const edited = chart([ev(0, 8, 'Am')], { edited: true, source: 'user', autoChords: OLD });
    const after = applyReanalysis(song({}, edited), chart(NEW, { version: 2 })).chart;
    expect(classifyOutcome(edited, after)).toBe('auto-only');
    expect(entryAfterSuccess(undefined, edited, after, 'auto-only', 9)).toEqual({ reviewPending: true });
    const unchanged = applyReanalysis(song({}, edited), chart(OLD, { version: 2 })).chart;
    expect(entryAfterSuccess(undefined, edited, unchanged, 'auto-only', 9)).toBeUndefined();
  });
});

describe('stored bookkeeping', () => {
  it('sanitizes whatever comes back from storage', () => {
    expect(sanitizeMeta(null)).toEqual({});
    expect(sanitizeMeta([1, 2])).toEqual({});
    expect(
      sanitizeMeta({
        a: { failVersion: 2, attempts: 99, retryAt: 5, lastError: 'x', chartReplacedAt: 3, reviewPending: true },
        b: { attempts: 'lots' },
        c: 'nope',
        d: { failVersion: 2, attempts: 0 },
      }),
    ).toEqual({ a: { failVersion: 2, attempts: MAX_ATTEMPTS, retryAt: 5, lastError: 'x', chartReplacedAt: 3, reviewPending: true } });
  });

  it('estimates the time for a batch', () => {
    const s = (duration: number) => ({ chart: chart([], { duration }) });
    expect(estimateSeconds([s(200), s(100)], 0.2)).toBeCloseTo(2 * 3 + 60);
    expect(formatEstimate(30)).toBe('under a minute');
    expect(formatEstimate(600)).toBe('about 10 min');
    expect(formatEstimate(5400)).toBe('about 1.5 h');
  });
});
