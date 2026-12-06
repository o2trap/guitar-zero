import { describe, expect, it } from 'vitest';
import { MAX_ATTEMPTS } from '../storage/reanalysis';
import type { QueueSnapshot } from '../storage/reanalysisQueue';
import type { Chart, Difficulty, LevelChart, SongRecord } from '../types';
import { cardUpgrade, oldChartLevels } from './upgradeState';

const level = (difficulty: Difficulty): LevelChart => ({ difficulty, chords: [], strums: [] });
const chart = (version: number, extra: Partial<Chart> = {}): Chart => ({
  chords: [],
  beat: { bpm: 1, beats: [], confidence: 0 },
  duration: 8,
  levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') },
  version,
  ...extra,
});
const song = (extra: Partial<SongRecord> = {}): SongRecord => ({ id: 's', source: 'file', title: 'S', chart: chart(1), audio: new Blob(['x']), createdAt: 0, best: {}, ...extra });
const snap = (over: Partial<QueueSnapshot> = {}): QueueSnapshot => ({ version: 2, jobs: {}, meta: {}, paused: false, secondsPerAudioSecond: 0.2, ...over });
const opts = { rescanSupported: true, now: 0 };

describe('song card upgrade state', () => {
  it('running / queued come from the queue', () => {
    expect(cardUpgrade(song(), snap({ jobs: { s: { state: 'running', progress: 0.4 } } }), opts)).toEqual({ kind: 'running', progress: 0.4 });
    expect(cardUpgrade(song(), snap({ jobs: { s: { state: 'queued' } } }), opts)).toEqual({ kind: 'queued' });
  });

  it('chart-only → re-pick; YouTube → rescan (only where scanning works)', () => {
    expect(cardUpgrade(song({ audio: undefined }), snap(), opts)).toEqual({ kind: 'repick' });
    expect(cardUpgrade(song({ source: 'youtube', audio: undefined }), snap(), opts)).toEqual({ kind: 'rescan' });
    expect(cardUpgrade(song({ source: 'youtube', audio: undefined }), snap(), { ...opts, rescanSupported: false })).toBeNull();
  });

  it('gave up → "old chords kept"; backing off → nothing shown', () => {
    expect(cardUpgrade(song(), snap({ meta: { s: { failVersion: 2, attempts: MAX_ATTEMPTS, lastError: 'x' } } }), opts)).toEqual({ kind: 'failed', error: 'x' });
    expect(cardUpgrade(song(), snap({ meta: { s: { failVersion: 2, attempts: 1, retryAt: 99 } } }), opts)).toBeNull();
  });

  it('review for edited charts with new automatic chords; nothing for current songs', () => {
    const edited = song({ chart: chart(2, { edited: true, source: 'user' }) });
    expect(cardUpgrade(edited, snap({ meta: { s: { reviewPending: true } } }), opts)).toEqual({ kind: 'review' });
    expect(cardUpgrade(song({ chart: chart(2) }), snap(), opts)).toBeNull();
  });

  it('marks best scores set before the chart was replaced', () => {
    const b = (at: number) => ({ score: 1, accuracy: 1, grade: 'S' as const, stars: 5, maxCombo: 1, at });
    const s = song({ best: { beginner: b(5), pro: b(50) } });
    expect(oldChartLevels(s, snap({ meta: { s: { chartReplacedAt: 10 } } }))).toEqual({ beginner: true });
  });
});
