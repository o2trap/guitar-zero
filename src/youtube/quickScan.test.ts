import { beforeAll, describe, expect, it } from 'vitest';
import essentiaPkg from 'essentia.js';
import type { EssentiaInstance, EssentiaWASMModule } from '../analysis/essentiaTypes';
import { analyzeRaw, type RawAnalysis } from '../analysis/essentiaAnalyzer';
import { strummedProgression } from '../analysis/testSynth';
import { chooseScanRate, mapAnalysisToSong, runQuickScan, ScanError, type ScanProgress } from './quickScan';
import { SimWorld, fakeCapture } from './scanSim';
import type { CapturedAudio } from './timeMap';
import { TimeMap } from './timeMap';

const SR = 48000;
const AD_VALUE = -1;
const SILENCE_VALUE = -2;

/**
 * 60 s song played at 2x with: an ad at song 10 s (state PLAYING, time frozen, 5 s), a buffering
 * stall at song 25 s (1.5 s), and a user seek from 35 s to 45 s. During the ad the reported time
 * keeps advancing for 1 s of song time before freezing (like the IFrame API's extrapolation), so
 * the ad is detected late. True capture latency 0.1 s
 * (= the default `captureLatencySec`), random block delivery delay up to 30 ms, +-10 ms jitter on
 * getCurrentTime().
 */
function scenario(content: (song: number) => number, ad: (t: number) => number, silence: number) {
  const w = new SimWorld({
    duration: 60,
    sampleRate: SR,
    blockFrames: 4096,
    latency: 0.1,
    maxArrivalDelay: 0.03,
    timeJitter: 0.01,
    content,
    ad,
    silence,
    seed: 7,
    adExtrapolationCap: 1,
  });
  w.onSongReach(10, (x) => x.ad(5));
  w.onSongReach(25, (x) => x.buffer(1.5));
  w.onSongReach(35, (x) => x.userSeek(45));
  return w;
}

describe('runQuickScan time mapping at 2x (ramp-coded audio, stub analyser)', () => {
  // Each emitted sample's value IS the song position it was emitted at, so every captured sample
  // tells us its true song time. Ad audio is -1, silence -2.
  let captured: CapturedAudio;
  let chart: Awaited<ReturnType<typeof runQuickScan>>;
  let world: SimWorld;
  const progress: ScanProgress[] = [];
  let analysedRate = 0;

  beforeAll(async () => {
    world = scenario((song) => song, () => AD_VALUE, SILENCE_VALUE);
    chart = await runQuickScan(world, fakeCapture(), (p) => progress.push(p), undefined, {
      onCaptured: (c) => (captured = c),
      deps: {
        startRecorder: world.recorderFactory(),
        analyze: async (audio, timeScale) => {
          analysedRate = timeScale;
          // Fake analysis in CAPTURE seconds: a chord change where the audio reaches song 20.0,
          // and a beat wherever it crosses a whole second.
          const x = audio.samples;
          const sr = audio.sampleRate;
          let c20 = -1;
          const beats: number[] = [];
          for (let i = 1; i < x.length; i++) {
            if (c20 < 0 && x[i - 1] < 20 && x[i] >= 20) c20 = i / sr;
            if (Math.floor(x[i]) > Math.floor(x[i - 1]) && x[i] - x[i - 1] < 0.01) beats.push(i / sr);
          }
          const dur = x.length / sr;
          const raw: RawAnalysis = {
            chords: [
              { time: 0, duration: c20, chord: 'C' },
              { time: c20, duration: dur - c20, chord: 'G' },
            ],
            beat: { bpm: 120, beats, confidence: 0.8 },
            duration: dur,
            version: 1,
          };
          return raw;
        },
      },
    });
  }, 60000);

  it('scans at 2x, restores rate 1 and pauses at the end', () => {
    expect(analysedRate).toBe(2);
    expect(world.commands).toContain('rate 2');
    const last = world.commands.slice(-2);
    expect(last).toEqual(['pause', 'rate 1']);
    expect(world.getPlaybackRate()).toBe(1);
  });

  it('excludes ad audio and silence (buffering, pauses, pre-roll)', () => {
    let min = Infinity;
    for (let i = 0; i < captured.samples.length; i++) min = Math.min(min, captured.samples[i]);
    expect(min).toBeGreaterThanOrEqual(0);
  });

  it('maps every captured sample to its song time within 10 ms', () => {
    const { samples, sampleRate, map } = captured;
    let worst = 0;
    for (let i = 0; i < samples.length; i += 97) {
      const err = Math.abs(map.toSongTime(i / sampleRate) - samples[i]);
      worst = Math.max(worst, err);
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('splits into segments at the ad, the stall and the seek, and fills the gaps', () => {
    const segs = captured.map.segments;
    expect(segs.length).toBeGreaterThanOrEqual(4);
    // Song order, no overlaps.
    for (let i = 1; i < segs.length; i++) {
      const prevEnd = segs[i - 1].songStart + segs[i - 1].rate * segs[i - 1].duration;
      expect(segs[i].songStart).toBeGreaterThanOrEqual(prevEnd - 1e-6);
    }
    // The skipped 35..45 s range was re-captured by seeking back after the main pass.
    expect(world.commands.some((c) => /^seek 3[2-5]\./.test(c))).toBe(true);
    const ranges = captured.map.songRanges(0.75);
    const covered = (t: number) => ranges.some(([a, b]) => t >= a && t <= b);
    for (const t of [5, 10, 12, 20, 25, 26, 36, 40, 44, 50, 58]) expect(covered(t)).toBe(true);
    const last = progress[progress.length - 1];
    expect(last.phase).toBe('done');
    expect(last.coverage).toBeGreaterThan(0.97);
    expect(progress.some((p) => p.phase === 'paused-ad' && p.status === 'ad-or-stalled')).toBe(true);
    expect(progress.some((p) => p.phase === 'buffering')).toBe(true);
    expect(progress.some((p) => p.fillingGaps)).toBe(true);
  });

  it('puts the chord change at song 20.0 (+-10 ms) and derives bpm from mapped beats', () => {
    const g = chart.chords.find((c) => c.chord === 'G')!;
    expect(Math.abs(g.time - 20)).toBeLessThan(0.01);
    expect(chart.duration).toBe(60);
    expect(chart.beat.bpm).toBeCloseTo(60, 0);
    for (const b of chart.beat.beats) expect(Math.abs(b - Math.round(b))).toBeLessThan(0.01);
    expect(chart.levels.pro.strums.length).toBeGreaterThan(0);
    expect(chart.levels.beginner.chords.map((c) => c.chord)).toEqual(['C', 'G']);
  });
});

describe('runQuickScan full pipeline with the real analyser (2x synthetic audio)', () => {
  let essentia: EssentiaInstance;
  let wasm: EssentiaWASMModule;
  beforeAll(() => {
    wasm = essentiaPkg.EssentiaWASM as EssentiaWASMModule;
    essentia = new essentiaPkg.Essentia(essentiaPkg.EssentiaWASM) as EssentiaInstance;
  });

  it('chord change at song 20.0 s lands at 20.0 +- 0.25 s; ad audio never becomes a chord', async () => {
    // Song: 4 s per chord, strums every second (60 bpm). At 2x the player emits the same pitches
    // in half the time: 2 s per chord, strums every 0.5 s of audio.
    const chords = ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'Am'];
    const audio2x = strummedProgression(chords, { sampleRate: SR, chordSeconds: 2, strumRate: 2, noise: 0.01, seed: 11 });
    const adAudio = strummedProgression(['D#', 'D#'], { sampleRate: SR, chordSeconds: 2, strumRate: 3, seed: 5 });
    const content = (song: number) => audio2x[Math.min(audio2x.length - 1, Math.floor((song / 2) * SR))] ?? 0;
    const ad = (t: number) => adAudio[Math.floor(t * SR) % adAudio.length];
    const world = scenario(content, ad, 0);

    const chart = await runQuickScan(world, fakeCapture(), () => undefined, undefined, {
      deps: {
        startRecorder: world.recorderFactory(),
        analyze: async (a, timeScale) => analyzeRaw(essentia, wasm, a.samples, a.sampleRate, undefined, { timeScale }),
      },
    });

    const evs = chart.chords.filter((c) => c.chord !== 'N');
    const change = evs.find((e, i) => i > 0 && e.chord === 'G' && evs[i - 1].chord === 'C' && Math.abs(e.time - 20) < 2);
    expect(change).toBeDefined();
    expect(Math.abs(change!.time - 20)).toBeLessThanOrEqual(0.25);
    expect(chart.chords.some((c) => c.chord === 'D#')).toBe(false);
    // Most other changes (every 4 s) are also within 0.25 s, despite the seams.
    let good = 0;
    for (let k = 1; k < chords.length; k++) {
      const t = 4 * k;
      if (evs.some((e) => e.chord === chords[k] && Math.abs(e.time - t) <= 0.25)) good++;
    }
    expect(good).toBeGreaterThanOrEqual(12);
    expect(chart.duration).toBe(60);
    expect(chart.levels.advanced.chords.length).toBeGreaterThan(5);
  }, 60000);
});

describe('chooseScanRate', () => {
  it('prefers 2, else the fastest available <= 2, never below 1', () => {
    expect(chooseScanRate([0.25, 0.5, 1, 1.5, 2])).toBe(2);
    expect(chooseScanRate([0.5, 1, 1.25, 1.75])).toBe(1.75);
    expect(chooseScanRate([0.5, 1, 1.5, 2, 3])).toBe(2);
    expect(chooseScanRate([1])).toBe(1);
    expect(chooseScanRate([])).toBe(1);
  });
});

describe('runQuickScan fallback rate and errors', () => {
  it('uses 1.5x when 2x is not offered, and maps at that rate', async () => {
    const world = new SimWorld({
      duration: 20,
      sampleRate: SR,
      content: (s) => s,
      silence: SILENCE_VALUE,
      availableRates: [0.5, 1, 1.5],
      timeJitter: 0.005,
      maxArrivalDelay: 0.02,
    });
    let captured: CapturedAudio | null = null;
    let usedRate = 0;
    await runQuickScan(world, fakeCapture(), () => undefined, undefined, {
      onCaptured: (c) => (captured = c),
      deps: {
        startRecorder: world.recorderFactory(),
        analyze: async (a, timeScale) => {
          usedRate = timeScale;
          return { chords: [], beat: { bpm: 0, beats: [], confidence: 0 }, duration: a.samples.length / a.sampleRate, version: 1 };
        },
      },
    });
    expect(usedRate).toBe(1.5);
    const c = captured!;
    expect(c.map.segments.every((s) => s.rate === 1.5)).toBe(true);
    for (let i = 0; i < c.samples.length; i += 211) {
      expect(Math.abs(c.map.toSongTime(i / c.sampleRate) - c.samples[i])).toBeLessThan(0.01);
    }
  });

  it('applies a configured captureLatencySec (0.25 s true latency)', async () => {
    const world = new SimWorld({ duration: 20, sampleRate: SR, latency: 0.25, content: (s) => s, silence: SILENCE_VALUE, timeJitter: 0.01, maxArrivalDelay: 0.03 });
    let captured: CapturedAudio | null = null;
    await runQuickScan(world, fakeCapture(), () => undefined, undefined, {
      captureLatencySec: 0.25,
      onCaptured: (c) => (captured = c),
      deps: {
        startRecorder: world.recorderFactory(),
        analyze: async (a) => ({ chords: [], beat: { bpm: 0, beats: [], confidence: 0 }, duration: a.samples.length / a.sampleRate, version: 1 }),
      },
    });
    const c = captured!;
    let min = Infinity;
    for (let i = 0; i < c.samples.length; i++) min = Math.min(min, c.samples[i]);
    expect(min).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < c.samples.length; i += 211) {
      expect(Math.abs(c.map.toSongTime(i / c.sampleRate) - c.samples[i])).toBeLessThan(0.01);
    }
  });

  it('rejects silent capture with ScanError("silent")', async () => {
    const world = new SimWorld({ duration: 8, sampleRate: SR, content: () => 0 });
    await expect(
      runQuickScan(world, fakeCapture(), () => undefined, undefined, {
        deps: { startRecorder: world.recorderFactory(), analyze: async () => Promise.reject(new Error('unreachable')) },
      }),
    ).rejects.toMatchObject({ name: 'ScanError', code: 'silent' });
    expect(ScanError).toBeDefined();
  });

  it('aborts with AbortError and restores the player', async () => {
    const world = new SimWorld({ duration: 60, sampleRate: SR, content: (s) => Math.sin(s * 1000) });
    const ac = new AbortController();
    const p = runQuickScan(world, fakeCapture(), (pr) => {
      if (pr.songTime > 5) ac.abort();
    }, ac.signal, { deps: { startRecorder: world.recorderFactory() } });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(world.getPlaybackRate()).toBe(1);
    expect(world.getPlayerState()).toBe(2);
  });
});

describe('mapAnalysisToSong', () => {
  it('splits chords at long coverage gaps and bridges short ones', () => {
    // Two segments: capture 0..5 s -> song 0..10, capture 5..10 s -> song 13..23 (3 s gap).
    const map = new TimeMap([
      { captureStart: 0, duration: 5, songStart: 0, rate: 2 },
      { captureStart: 5, duration: 5, songStart: 13, rate: 2 },
    ]);
    const raw: RawAnalysis = {
      chords: [
        { time: 0, duration: 4, chord: 'C' },
        { time: 4, duration: 6, chord: 'G' },
      ],
      beat: { bpm: 240, beats: [0.25, 0.5, 0.75, 1, 5.25, 5.5], confidence: 0.5 },
      duration: 10,
      version: 1,
    };
    const chart = mapAnalysisToSong(raw, map, 25, 2);
    expect(chart.chords.map((c) => [c.chord, +c.time.toFixed(3), +(c.time + c.duration).toFixed(3)])).toEqual([
      ['C', 0, 8],
      ['G', 8, 10],
      ['G', 13, 23],
    ]);
    expect(chart.beat.beats).toEqual([0.5, 1, 1.5, 2, 13.5, 14]);
    expect(chart.beat.bpm).toBeCloseTo(120, 5);
  });
});
