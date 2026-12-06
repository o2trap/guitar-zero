import { describe, expect, it } from 'vitest';
import { CaptureTimeline, TimeMap, coverageOf, gapsOf, median, mergeRanges } from './timeMap';

const SR = 1000; // small rate keeps the tests readable: 100-sample blocks = 0.1 s
const BLOCK = 100;

/** Block whose samples encode the song time they were played at (ramp at `rate`). */
function block(songStartOfAudio: number, rate: number, latency: number, delay = 0) {
  const samples = new Float32Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) samples[i] = songStartOfAudio + (rate * i) / SR;
  const songAtEnd = songStartOfAudio + (rate * BLOCK) / SR;
  // The anchor is sampled `delay + latency` (context s) after the last sample was played.
  return { samples, songTime: songAtEnd + rate * (latency + delay), rate, arrivalDelaySec: delay };
}

describe('TimeMap', () => {
  const map = new TimeMap([
    { captureStart: 0, duration: 2, songStart: 10, rate: 2 },
    { captureStart: 2, duration: 1, songStart: 30, rate: 2 },
  ]);
  it('maps piecewise-linearly, with seam bias', () => {
    expect(map.toSongTime(0)).toBe(10);
    expect(map.toSongTime(1)).toBe(12);
    expect(map.toSongTime(2)).toBe(30);
    expect(map.toSongTime(2, 'end')).toBe(14);
    expect(map.toSongTime(2.5)).toBe(31);
    expect(map.toSongTime(4)).toBe(34); // extrapolated
    expect(map.captureDuration).toBe(3);
    expect(map.songRanges()).toEqual([
      [10, 14],
      [30, 32],
    ]);
  });
  it('empty map is identity', () => {
    expect(new TimeMap([]).toSongTime(3)).toBe(3);
  });
});

describe('CaptureTimeline', () => {
  it('maps a clean run exactly, correcting capture latency and arrival delay', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0.1, holdSec: 0.3 });
    for (let k = 0; k < 50; k++) tl.push(block(5 + 0.2 * k, 2, 0.1, (k % 3) * 0.01), { accept: true });
    tl.flush();
    const { samples, map } = tl.build();
    expect(samples.length).toBe(50 * BLOCK);
    for (let i = 0; i < samples.length; i += 37) expect(map.toSongTime(i / SR)).toBeCloseTo(samples[i], 4);
    expect(tl.coverage(20)).toBeCloseTo(10 / 20, 3);
  });

  it('a wrong latency assumption shifts the map by rate x error', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0.1, holdSec: 0 });
    for (let k = 0; k < 20; k++) tl.push(block(0.2 * k, 2, 0.15), { accept: true });
    tl.flush();
    const { samples, map } = tl.build();
    expect(map.toSongTime(1) - samples[1000]).toBeCloseTo(2 * 0.05, 6);
  });

  it('holds blocks on probation: a suspect drop discards them, a clean drop commits all but the tail', () => {
    const a = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0.5, cleanTrimSec: 0.2 });
    for (let k = 0; k < 10; k++) a.push(block(0.2 * k, 2, 0), { accept: true });
    // 10 blocks = 1 s pushed, 0.5 s on probation.
    expect(a.acceptedSeconds).toBeCloseTo(0.5, 6);
    a.push(block(2, 2, 0), { accept: false, suspect: true });
    expect(a.acceptedSeconds).toBeCloseTo(0.5, 6);
    expect(a.droppedSeconds).toBeCloseTo(0.6, 6);

    const b = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0.5, cleanTrimSec: 0.2 });
    for (let k = 0; k < 10; k++) b.push(block(0.2 * k, 2, 0), { accept: true });
    b.push(block(2, 2, 0), { accept: false });
    expect(b.acceptedSeconds).toBeCloseTo(0.8, 6);
  });

  it('starts a new segment after every drop and on an anchor discontinuity', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0 });
    for (let k = 0; k < 10; k++) tl.push(block(0.2 * k, 2, 0), { accept: true });
    tl.push(block(99, 2, 0), { accept: false });
    for (let k = 0; k < 10; k++) tl.push(block(10 + 0.2 * k, 2, 0), { accept: true });
    // Anchors jump by +5 s without the gate noticing (e.g. a skip inside one block).
    for (let k = 0; k < 10; k++) tl.push(block(17 + 0.2 * k, 2, 0), { accept: true });
    tl.flush();
    expect(tl.segmentCount).toBe(3);
    const { samples, map } = tl.build();
    expect(map.segments.map((s) => +s.songStart.toFixed(6))).toEqual([0, 10, 17]);
    for (let i = 0; i < samples.length; i += 13) expect(map.toSongTime(i / SR)).toBeCloseTo(samples[i], 4);
    expect(tl.gaps(30, 0.5).map((g) => g.map((x) => +x.toFixed(3)))).toEqual([
      [2, 10],
      [12, 17],
      [19, 30],
    ]);
  });

  it('trims overlaps so each song instant appears once, concatenated in song order', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0 });
    for (let k = 0; k < 10; k++) tl.push(block(10 + 0.2 * k, 2, 0), { accept: true }); // song 10..12
    tl.push(block(0, 2, 0), { accept: false });
    for (let k = 0; k < 15; k++) tl.push(block(0.2 * k, 2, 0), { accept: true }); // song 0..3
    tl.push(block(0, 2, 0), { accept: false });
    for (let k = 0; k < 10; k++) tl.push(block(9 + 0.2 * k, 2, 0), { accept: true }); // song 9..11 (overlaps)
    tl.flush();
    const { samples, map } = tl.build();
    expect(map.songRanges(1e-3).map((r) => r.map((x) => +x.toFixed(3)))).toEqual([
      [0, 3],
      [9, 12],
    ]);
    for (let i = 1; i < samples.length; i++) {
      if (map.indexAt(i / SR) === map.indexAt((i - 1) / SR)) expect(samples[i]).toBeGreaterThan(samples[i - 1]);
    }
    for (let i = 0; i < samples.length; i += 7) expect(map.toSongTime(i / SR)).toBeCloseTo(samples[i], 4);
  });

  it('is robust to outlier anchors (median)', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0, discontinuitySec: 1 });
    for (let k = 0; k < 40; k++) {
      const b = block(0.2 * k, 2, 0);
      if (k % 10 === 3) b.songTime += 0.4; // occasional late update
      tl.push(b, { accept: true });
    }
    tl.flush();
    const { samples, map } = tl.build();
    for (let i = 0; i < samples.length; i += 11) expect(Math.abs(map.toSongTime(i / SR) - samples[i])).toBeLessThan(1e-4);
  });

  it('drops segments shorter than minSegmentSec', () => {
    const tl = new CaptureTimeline({ sampleRate: SR, captureLatencySec: 0, holdSec: 0, minSegmentSec: 0.25 });
    tl.push(block(0, 2, 0), { accept: true });
    tl.push(block(0, 2, 0), { accept: false });
    expect(tl.build().samples.length).toBe(0);
  });
});

describe('range helpers', () => {
  it('merge, coverage, gaps, median', () => {
    expect(mergeRanges([[3, 4], [0, 1], [0.5, 2]])).toEqual([[0, 2], [3, 4]]);
    expect(coverageOf([[0, 5], [8, 12]], 10)).toBeCloseTo(0.7);
    expect(gapsOf([[1, 5], [8, 9]], 10, 0.5)).toEqual([[0, 1], [5, 8], [9, 10]]);
    expect(gapsOf([[0, 10]], 10)).toEqual([]);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
