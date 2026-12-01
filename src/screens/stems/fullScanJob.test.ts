// @vitest-environment node
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Difficulty, LevelChart, SongRecord } from '../../types';

const level = (difficulty: Difficulty): LevelChart => ({ difficulty, chords: [{ time: 0, duration: 4, chord: 'C' }], strums: [] });
vi.mock('../../analysis/difficulty', () => ({
  buildAllLevels: vi.fn(() => ({ beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') })),
}));

import { closeDB, getSong, putSong } from '../../storage/db';
import { getBacking, markStemsFailed, putBacking } from '../../storage/stems';
import { runQuickScan } from '../../youtube/quickScan';
import { fakeCapture, SimWorld } from '../../youtube/scanSim';
import { runFileFullScan, runYouTubeFullScan, StemsUnsupportedError, toStemInput, type FullScanProgress, type PcmBuffer } from './fullScanJob';
import { coveredSongRanges, renderSongTimeline } from './songTimeline';
import { __test, loadStemsApi, setStemsApi, stemsBuilt, StemsUnavailableError, type Stems, type StemsApi } from './stemsApi';
import { TimeMap, type CapturedAudio } from '../../youtube/timeMap';

// ---------------------------------------------------------------------------
// mock stems core

interface MockOpts {
  ok?: boolean;
  failSeparate?: boolean;
  /** Separation waits here (resolve to continue). */
  gate?: Promise<void>;
}

function mockApi(o: MockOpts = {}): StemsApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    modelInfo: { url: 'https://huggingface.co/x/htdemucs_6s.onnx', bytes: 1000, source: 'Hugging Face', licenceNote: 'unverified' },
    async getStemSupport() {
      calls.push('support');
      return o.ok === false ? { ok: false, backend: null, reason: 'Needs 4 GB of memory.' } : { ok: true, backend: 'wasm', estSecondsPerMinute: 30 };
    },
    async ensureModel(onProgress) {
      calls.push('model');
      onProgress?.({ loaded: 500, total: 1000 });
      onProgress?.({ loaded: 1000, total: 1000 });
      return {};
    },
    async deleteModel() {},
    async separateStems(input, onProgress, signal) {
      calls.push(`separate ${input.sampleRate} ${input.left.length}`);
      const total = 4;
      for (let done = 1; done <= total; done++) {
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
        if (o.gate && done === 2) {
          await Promise.race([
            o.gate,
            new Promise((_, rej) => signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true })),
          ]);
        }
        if (o.failSeparate && done === 3) throw new Error('GPU device lost');
        onProgress?.({ done, total, etaSec: (total - done) * 2 });
      }
      const zero = { left: new Float32Array(input.left.length), right: new Float32Array(input.left.length) };
      // Everything ends up in "other" except a fake guitar part.
      const s: Stems = {
        drums: zero,
        bass: zero,
        vocals: zero,
        piano: zero,
        other: { left: input.left, right: input.right },
        guitar: { left: input.left.map(() => 99), right: input.right.map(() => 99) },
      };
      return s;
    },
    makeBacking(stems) {
      calls.push('backing');
      const n = stems.other.left.length;
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      for (const k of ['drums', 'bass', 'other', 'vocals', 'piano'] as const) {
        for (let i = 0; i < n; i++) {
          left[i] += stems[k].left[i];
          right[i] += stems[k].right[i];
        }
      }
      return { left, right, sampleRate: 44100 };
    },
    async encodeBacking(b) {
      calls.push('encode');
      // "Encoding" = raw float32 left channel, so tests can read it back.
      return new Blob([b.left.slice().buffer], { type: 'audio/x-test-f32' });
    },
    backingKey: (id) => id,
  };
}

async function readF32(blob: Blob): Promise<Float32Array> {
  return new Float32Array(await blob.arrayBuffer());
}

const pcm = (seconds: number, sampleRate = 44100, channels = 2): PcmBuffer => {
  const n = Math.round(seconds * sampleRate);
  const ch = Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (_, i) => Math.sin(i / (10 + c))));
  return { numberOfChannels: channels, sampleRate, length: n, getChannelData: (c) => ch[c] };
};

const fileSong = (): SongRecord => ({
  id: 'hash-1',
  source: 'file',
  title: 'My song',
  chart: { chords: [{ time: 0, duration: 4, chord: 'C' }], beat: { bpm: 100, beats: [], confidence: 0 }, duration: 2, levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') }, version: 3 },
  audio: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }),
  createdAt: 1,
  best: { pro: { score: 5000, accuracy: 0.9, grade: 'A', stars: 4, maxCombo: 30, at: 1 } },
});

const storage = { putBacking, markStemsFailed };

beforeEach(async () => {
  await closeDB();
  globalThis.indexedDB = new IDBFactory();
});

// ---------------------------------------------------------------------------

describe('runFileFullScan (mocked stems core)', () => {
  it('model → decode → separate → backing → encode → store; progress is ordered with an ETA', async () => {
    await putSong(fileSong());
    const api = mockApi();
    const progress: FullScanProgress[] = [];
    const rec = await runFileFullScan(fileSong(), (p) => progress.push(p), undefined, { ...storage, api, decode: async () => pcm(2, 48000), now: () => 777 });
    expect(api.calls).toEqual(['support', 'model', `separate 44100 ${2 * 44100}`, 'backing', 'encode']);
    expect(rec.stems).toEqual({ status: 'ready', backingKey: 'hash-1', createdAt: 777, engine: 'htdemucs_6s/wasm' });
    const stored = await getBacking('hash-1');
    expect(stored?.meta).toMatchObject({ engine: 'htdemucs_6s/wasm', sampleRate: 44100, duration: 2, mime: 'audio/x-test-f32' });
    // The guitar (99s) isn't in the backing.
    const back = await readF32(stored!.blob);
    expect(Math.max(...back.subarray(0, 1000))).toBeLessThan(2);
    // Progress: phases in order, overall never goes back, ends at 1.
    const phases = [...new Set(progress.map((p) => p.phase))];
    expect(phases).toEqual(['model', 'decoding', 'separating', 'encoding', 'saving', 'done']);
    for (let i = 1; i < progress.length; i++) expect(progress[i].overall).toBeGreaterThanOrEqual(progress[i - 1].overall - 1e-9);
    expect(progress.at(-1)!.overall).toBe(1);
    expect(progress.find((p) => p.phase === 'model' && p.loaded === 500)?.total).toBe(1000);
    const sep = progress.filter((p) => p.phase === 'separating');
    expect(sep[0].etaSec).toBeCloseTo(1, 5); // 2 s at 30 s/min, before the first chunk
    expect(sep.at(-1)).toMatchObject({ done: 4, chunks: 4, etaSec: 0 });
    // Chart and scores untouched.
    const after = (await getSong('hash-1'))!;
    expect(after.chart.chords).toEqual(fileSong().chart.chords);
    expect(after.best.pro?.score).toBe(5000);
  });

  it('cancel: rejects with AbortError and leaves the song exactly as it was', async () => {
    await putSong(fileSong());
    let release!: () => void;
    const api = mockApi({ gate: new Promise<void>((r) => (release = r)) });
    const ac = new AbortController();
    const p = runFileFullScan(fileSong(), (pr) => pr.phase === 'separating' && pr.done === 1 && ac.abort(), ac.signal, { ...storage, api, decode: async () => pcm(1) });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    release();
    const rec = (await getSong('hash-1'))!;
    expect(rec.stems).toBeUndefined();
    expect(await getBacking('hash-1')).toBeUndefined();
    expect(api.calls).not.toContain('encode');
  });

  it('failure: song.stems = failed, chart/audio/scores intact, no backing stored', async () => {
    await putSong(fileSong());
    const api = mockApi({ failSeparate: true });
    await expect(runFileFullScan(fileSong(), () => undefined, undefined, { ...storage, api, decode: async () => pcm(1) })).rejects.toThrow('GPU device lost');
    const rec = (await getSong('hash-1'))!;
    expect(rec.stems).toEqual({ status: 'failed', error: 'GPU device lost' });
    expect(rec.audio).toBeDefined();
    expect(rec.chart.chords).toEqual(fileSong().chart.chords);
    expect(rec.best.pro?.score).toBe(5000);
    expect(await getBacking('hash-1')).toBeUndefined();
  });

  it('weak device: StemsUnsupportedError with the reason, nothing downloaded, song untouched', async () => {
    await putSong(fileSong());
    const api = mockApi({ ok: false });
    await expect(runFileFullScan(fileSong(), () => undefined, undefined, { ...storage, api, decode: async () => pcm(1) })).rejects.toBeInstanceOf(StemsUnsupportedError);
    expect(api.calls).toEqual(['support']);
    expect((await getSong('hash-1'))!.stems).toBeUndefined();
  });

  it('a song deleted while separating: rejects, nothing stored', async () => {
    const api = mockApi();
    await expect(runFileFullScan(fileSong(), () => undefined, undefined, { ...storage, api, decode: async () => pcm(1) })).rejects.toMatchObject({ name: 'SongGoneError' });
    expect(await getBacking('hash-1')).toBeUndefined();
  });

  it('toStemInput: stereo 44.1 kHz; mono is duplicated; other rates resampled', () => {
    const m = toStemInput(pcm(1, 22050, 1));
    expect(m.sampleRate).toBe(44100);
    expect(m.left.length).toBe(44100);
    expect(m.right).toBe(m.left);
    const s = toStemInput(pcm(1, 44100, 2));
    expect(s.left).not.toBe(s.right);
  });
});

// ---------------------------------------------------------------------------

describe('renderSongTimeline (captured audio → song time, gaps = silence)', () => {
  it('places each segment at its song time, fills gaps with silence and fades the seams', () => {
    const inRate = 1000;
    // Capture 0..2 s → song 0..2; capture 2..3 s → song 5..6 (3 s gap). Value = capture index.
    const samples = Float32Array.from({ length: 3000 }, () => 1);
    const map = new TimeMap([
      { captureStart: 0, duration: 2, songStart: 0, rate: 1 },
      { captureStart: 2, duration: 1, songStart: 5, rate: 1 },
    ]);
    const out = renderSongTimeline({ samples, sampleRate: inRate, map }, 7, { outRate: 1000, fadeSec: 0.01 });
    expect(out.length).toBe(7000);
    expect(out[1000]).toBe(1);
    expect(out[3000]).toBe(0);
    expect(out[5500]).toBe(1);
    expect(out[6500]).toBe(0);
    // Fade into the gap at 2 s and out of it at 5 s.
    expect(out[1999]).toBe(0);
    expect(out[1995]).toBeCloseTo(0.4, 5);
    expect(out[5000]).toBe(0);
    expect(out[5005]).toBeCloseTo(0.5, 5);
    // No fade at the very start of the song.
    expect(out[0]).toBe(1);
    expect(coveredSongRanges({ samples, sampleRate: inRate, map }, 7)).toEqual([
      [0, 2],
      [5, 6],
    ]);
  });
});

describe('runYouTubeFullScan: 1x capture mapped to song time, ad/seek gaps filled with silence', () => {
  it('backing sample at song t carries the audio played at song t; never ad audio; silence where uncaptured', async () => {
    const SR = 48000;
    const AD = -1;
    // Content sample value = song position (ramp), ad audio = -1, silence = -2.
    const world = new SimWorld({
      duration: 40,
      sampleRate: SR,
      blockFrames: 4096,
      latency: 0.1,
      maxArrivalDelay: 0.03,
      timeJitter: 0.01,
      content: (song) => song,
      ad: () => AD,
      silence: -2,
      seed: 3,
      adExtrapolationCap: 0.5,
    });
    world.onSongReach(8, (x) => x.ad(4));
    world.onSongReach(20, (x) => x.buffer(1.5));
    world.onSongReach(26, (x) => x.userSeek(33)); // 26..33 never captured (no gap passes)
    const api = mockApi();
    const progress: FullScanProgress[] = [];
    const scanRates: number[] = [];
    let captured: CapturedAudio | null = null;
    const res = await runYouTubeFullScan((p) => progress.push(p), undefined, {
      api,
      now: () => 5,
      scan: (onP, signal, options) =>
        runQuickScan(world, fakeCapture(), onP, signal, {
          ...options,
          onCaptured: (c) => {
            captured = c;
            options.onCaptured(c);
          },
          maxGapPasses: 0,
          deps: {
            startRecorder: world.recorderFactory(),
            analyze: async (a, rate) => {
              scanRates.push(rate);
              return { chords: [{ time: 0, duration: a.samples.length / a.sampleRate, chord: 'C' }], beat: { bpm: 60, beats: [], confidence: 0 }, duration: a.samples.length / a.sampleRate, version: 3 };
            },
          },
        }),
    });
    expect(scanRates).toEqual([1]);
    expect(world.commands).toContain('rate 1');
    expect(world.commands).not.toContain('rate 2');
    expect(res.chart.duration).toBe(40);
    expect(res.meta).toEqual({ createdAt: 5, engine: 'htdemucs_6s/wasm', sampleRate: 44100, duration: 40 });
    expect(res.coverage).toBeGreaterThan(0.65);
    expect(res.coverage).toBeLessThan(0.9);

    const back = await readF32(res.backing);
    expect(back.length).toBe(40 * 44100);
    const at = (t: number) => back[Math.round(t * 44100)];
    // Never ad audio (-1) or the silence marker (-2) — those were gated out.
    let min = Infinity;
    for (let i = 0; i < back.length; i++) min = Math.min(min, back[i]);
    expect(min).toBeGreaterThanOrEqual(0);
    // Every captured song time carries the audio played at that song time (within 10 ms), across
    // the ad and the stall; every uncaptured one (ad lead-in discarded on probation, stall, the
    // range skipped by the seek) is silence.
    const ranges = coveredSongRanges(captured!, 40);
    const inside = (t: number, pad: number) => ranges.some(([a, b]) => t >= a + pad && t <= b - pad);
    let checkedIn = 0;
    let checkedOut = 0;
    for (let t = 0.5; t < 39.5; t += 0.05) {
      if (inside(t, 0.02)) {
        expect(Math.abs(at(t) - t)).toBeLessThan(0.01);
        checkedIn++;
      } else if (!inside(t, -0.02)) {
        expect(at(t)).toBe(0);
        checkedOut++;
      }
    }
    expect(checkedIn).toBeGreaterThan(500);
    expect(checkedOut).toBeGreaterThan(100);
    for (const t of [27, 29, 31, 32.5]) {
      expect(inside(t, 0)).toBe(false);
      expect(at(t)).toBe(0);
    }
    for (const t of [12, 22, 34]) expect(inside(t, 0)).toBe(true);
    // Progress walked capture → analysis → separation.
    const phases = [...new Set(progress.map((p) => p.phase))];
    expect(phases).toEqual(['model', 'capturing', 'analysing', 'separating', 'encoding', 'saving']);
  }, 60000);
});

describe('stemsApi loader', () => {
  it('uses the index module when present, else assembles the four contract modules', async () => {
    const api = mockApi();
    const fromIndex = await __test.loadReal({ x: async () => api }, {});
    expect(fromIndex.modelInfo.source).toBe('Hugging Face');
    const parts = await __test.loadReal(
      {},
      {
        a: async () => ({ getStemSupport: api.getStemSupport }),
        b: async () => ({ modelInfo: api.modelInfo, ensureModel: api.ensureModel, deleteModel: api.deleteModel }),
        c: async () => ({ separateStems: api.separateStems }),
        d: async () => ({ makeBacking: api.makeBacking, encodeBacking: api.encodeBacking, backingKey: api.backingKey }),
      },
    );
    expect(typeof parts.separateStems).toBe('function');
    await expect(__test.loadReal({ x: async () => ({ getStemSupport: api.getStemSupport }) }, {})).rejects.toBeInstanceOf(StemsUnavailableError);
    await expect(__test.loadReal({}, {})).rejects.toBeInstanceOf(StemsUnavailableError);
  });

  it('a fake can be installed (dev mock), and a build without the core says so', async () => {
    const api = mockApi();
    setStemsApi(api);
    expect(await loadStemsApi()).toBe(api);
    setStemsApi(null);
    if (!stemsBuilt()) await expect(loadStemsApi()).rejects.toBeInstanceOf(StemsUnavailableError);
  });
});
