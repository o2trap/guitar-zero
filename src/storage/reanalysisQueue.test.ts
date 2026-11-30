import { describe, expect, it } from 'vitest';
import type { Chart, ChordEvent, Difficulty, LevelChart, SongRecord } from '../types';
import { applyReanalysis } from './migrate';
import { BACKOFF_MS, MAX_ATTEMPTS, classifyOutcome, entryAfterSuccess, type ReanalysisMeta } from './reanalysis';
import { ReanalysisQueue, type QueueDeps, type QueueEvent } from './reanalysisQueue';

const V = 2;
const ev = (time: number, duration: number, chord: string): ChordEvent => ({ time, duration, chord });
const level = (difficulty: Difficulty): LevelChart => ({ difficulty, chords: [], strums: [] });
function chart(chords: ChordEvent[], version = 1, extra: Partial<Chart> = {}): Chart {
  return { chords, beat: { bpm: 120, beats: [0, 0.5], confidence: 1 }, duration: 60, levels: { beginner: level('beginner'), advanced: level('advanced'), pro: level('pro') }, version, ...extra };
}
function song(id: string, extra: Partial<SongRecord> = {}): SongRecord {
  return { id, source: 'file', title: `Song ${id}`, chart: chart([ev(0, 60, 'C')]), audio: new Blob([id]), createdAt: 1, best: {}, ...extra };
}

interface Call {
  id: string;
  audio: Blob;
  signal: AbortSignal;
  progress: (p: number) => void;
  resolve: (c: Chart) => void;
  reject: (e: unknown) => void;
  settled: boolean;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
async function settle(n = 4) {
  for (let i = 0; i < n; i++) await tick();
}

/** In-memory storage + a controllable analyser. */
function harness(initial: SongRecord[], initialMeta: ReanalysisMeta = {}) {
  const songs = new Map(initial.map((s) => [s.id, s]));
  let meta: ReanalysisMeta = { ...initialMeta };
  let now = 1_000_000;
  const calls: Call[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const blobId = new Map<Blob, string>();
  for (const s of initial) if (s.audio) blobId.set(s.audio, s.id);
  const deps: QueueDeps = {
    version: V,
    listSongs: async () => [...songs.values()],
    getSong: async (id) => songs.get(id),
    loadMeta: async () => ({ ...meta }),
    updateEntry: async (id, fn) => {
      const n = fn(meta[id]);
      meta = { ...meta };
      if (n) meta[id] = n;
      else delete meta[id];
      return { ...meta };
    },
    mapMeta: async (fn) => {
      const out: ReanalysisMeta = {};
      for (const [id, e] of Object.entries(meta)) {
        const n = fn(id, e);
        if (n) out[id] = n;
      }
      meta = out;
      return { ...meta };
    },
    commit: async (id, fresh) => {
      const rec = songs.get(id);
      if (!rec) return null;
      const merged = applyReanalysis(rec, fresh);
      const outcome = classifyOutcome(rec.chart, merged.chart);
      const e = entryAfterSuccess(meta[id], rec.chart, merged.chart, outcome, now);
      meta = { ...meta };
      if (e) meta[id] = e;
      else delete meta[id];
      songs.set(id, merged);
      return { record: merged, outcome, meta: { ...meta } };
    },
    analyze: (audio, progress, signal) =>
      new Promise<Chart>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        const call: Call = {
          id: blobId.get(audio) ?? '?',
          audio,
          signal,
          progress,
          settled: false,
          resolve: (c) => {
            call.settled = true;
            resolve(c);
          },
          reject: (e) => {
            call.settled = true;
            reject(e);
          },
        };
        calls.push(call);
      }),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms };
      timers.push(t);
      return t;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const q = new ReanalysisQueue(deps);
  const events: QueueEvent[] = [];
  q.onEvent((e) => events.push(e));
  return {
    q,
    deps,
    songs,
    calls,
    events,
    timers,
    blobId,
    get meta() {
      return meta;
    },
    /** Analyses in flight (not aborted, not finished). */
    live: () => calls.filter((c) => !c.signal.aborted && !c.settled),
    advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      for (const t of due) timers.splice(timers.indexOf(t), 1);
      for (const t of due) t.fn();
    },
  };
}

const fresh = (chords = [ev(0, 60, 'Cmaj7')]) => chart(chords, V);

describe('queue ordering and prioritisation', () => {
  it('runs one song at a time, in list order', async () => {
    const h = harness([song('a'), song('b'), song('c')]);
    await h.q.refresh();
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['a']);
    expect(h.q.getSnapshot().jobs).toEqual({ a: { state: 'running', progress: 0 }, b: { state: 'queued' }, c: { state: 'queued' } });
    h.live()[0].resolve(fresh());
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['b']);
    expect(h.songs.get('a')!.chart.version).toBe(V);
  });

  it('prioritize moves the focused song to the front without interrupting the running one', async () => {
    const h = harness([song('a'), song('b'), song('c')]);
    await h.q.refresh();
    await settle();
    h.q.prioritize('c');
    expect(h.live().map((c) => c.id)).toEqual(['a']);
    h.live()[0].resolve(fresh());
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['c']);
  });

  it('runNow pre-empts the running job (requeued, not a failure) and resolves with the outcome', async () => {
    const h = harness([song('a'), song('b')]);
    await h.q.refresh();
    await settle();
    const done = h.q.runNow('b');
    await settle();
    expect(h.calls[0].signal.aborted).toBe(true);
    expect(h.live().map((c) => c.id)).toEqual(['b']);
    expect(h.q.getSnapshot().jobs.a).toEqual({ state: 'queued' });
    h.live()[0].progress(0.5);
    expect(h.q.getSnapshot().jobs.b).toEqual({ state: 'running', progress: 0.5 });
    h.live()[0].resolve(fresh());
    const r = await done;
    expect(r).toMatchObject({ status: 'upgraded', outcome: 'replaced' });
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['a']);
    expect(h.meta.a).toBeUndefined();
  });

  it('skips current, chart-only and YouTube songs', async () => {
    const h = harness([song('cur', { chart: chart([], V) }), song('chartOnly', { audio: undefined }), song('yt:x', { source: 'youtube', audio: undefined }), song('old')]);
    await h.q.refresh();
    await settle();
    expect(Object.keys(h.q.getSnapshot().jobs)).toEqual(['old']);
  });
});

describe('pause while playing', () => {
  it('aborts the running job, starts nothing while paused, resumes with the same song first', async () => {
    const h = harness([song('a'), song('b')]);
    await h.q.refresh();
    await settle();
    h.q.setPaused('screen', true);
    await settle();
    expect(h.calls[0].signal.aborted).toBe(true);
    expect(h.live()).toHaveLength(0);
    expect(h.q.getSnapshot().paused).toBe(true);
    await h.q.refresh(); // new songs found while paused are queued, not started
    await settle();
    expect(h.live()).toHaveLength(0);
    h.q.setPaused('screen', false);
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['a']);
    expect(h.meta.a).toBeUndefined(); // the abort didn't count as an attempt
  });

  it('needs every pause reason lifted', async () => {
    const h = harness([song('a')]);
    h.q.setPaused('screen', true);
    h.q.setPaused('other', true);
    await h.q.refresh();
    h.q.setPaused('screen', false);
    await settle();
    expect(h.live()).toHaveLength(0);
    h.q.setPaused('other', false);
    await settle();
    expect(h.live()).toHaveLength(1);
  });
});

describe('failures', () => {
  it('a failure keeps the old chart, backs off, retries after the delay, and stops after MAX_ATTEMPTS', async () => {
    const h = harness([song('a')]);
    const before = h.songs.get('a')!.chart;
    await h.q.refresh();
    await settle();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      expect(h.live()).toHaveLength(1);
      h.live()[0].reject(new Error('worker crashed'));
      await settle();
      expect(h.songs.get('a')!.chart).toBe(before);
      expect(h.meta.a).toMatchObject({ failVersion: V, attempts: attempt, lastError: 'worker crashed' });
      expect(h.events.at(-1)).toMatchObject({ type: 'failed', id: 'a', exhausted: attempt === MAX_ATTEMPTS });
      expect(h.live()).toHaveLength(0); // no immediate retry
      if (attempt < MAX_ATTEMPTS) {
        const wait = BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
        h.advance(wait - 1000);
        await settle();
        expect(h.live()).toHaveLength(0);
        h.advance(2000);
        await settle();
      }
    }
    expect(h.timers).toHaveLength(0); // given up for this version: nothing scheduled
    h.advance(1e9);
    await h.q.refresh();
    await settle();
    expect(h.live()).toHaveLength(0);
    expect(h.q.shouldOfferUpgrade(h.songs.get('a')!)).toBe(false);
  });

  it('a chart that would still look outdated counts as a failure (no loop)', async () => {
    const h = harness([song('a')]);
    await h.q.refresh();
    await settle();
    h.live()[0].resolve(chart([ev(0, 60, 'D')], 1));
    await settle();
    expect(h.songs.get('a')!.chart.chords[0].chord).toBe('C');
    expect(h.meta.a?.attempts).toBe(1);
    expect(h.live()).toHaveLength(0);
  });

  it('a user-started run ignores back-off; "Re-analyse all" clears counters and re-runs current songs too', async () => {
    const h = harness([song('a'), song('b', { chart: chart([ev(0, 60, 'G')], V) })], { a: { failVersion: V, attempts: MAX_ATTEMPTS, retryAt: 0 } });
    await h.q.refresh();
    await settle();
    expect(h.live()).toHaveLength(0);
    const r = h.q.runNow('a');
    await settle();
    h.live()[0].reject(new Error('still broken'));
    expect(await r).toMatchObject({ status: 'failed', exhausted: true });
    const n = await h.q.reanalyseAll();
    expect(n).toBe(2);
    await settle();
    expect(h.meta.a).toBeUndefined();
    expect(h.live().map((c) => c.id)).toEqual(['a']);
    h.live()[0].resolve(fresh());
    await settle();
    expect(h.live().map((c) => c.id)).toEqual(['b']);
    h.live()[0].resolve(fresh([ev(0, 60, 'G')]));
    await settle();
    expect(h.events.filter((e) => e.type === 'upgraded').map((e) => (e as { outcome: string }).outcome)).toEqual(['replaced', 'same']);
  });
});

describe('edited charts', () => {
  it('keep their chords; only autoChords + version change, and a review is flagged', async () => {
    const user = [ev(0, 30, 'Am'), ev(30, 30, 'F')];
    const h = harness([song('a', { chart: chart(user, 1, { edited: true, source: 'user', autoChords: [ev(0, 60, 'C')] }) })]);
    await h.q.refresh();
    await settle();
    h.live()[0].resolve(fresh([ev(0, 60, 'Cmaj7')]));
    await settle();
    const c = h.songs.get('a')!.chart;
    expect(c.chords).toEqual(user);
    expect(c.autoChords).toEqual([ev(0, 60, 'Cmaj7')]);
    expect(c.version).toBe(V);
    expect(h.q.getSnapshot().meta.a).toEqual({ reviewPending: true });
    expect(h.events.at(-1)).toMatchObject({ type: 'upgraded', outcome: 'auto-only' });
    await h.q.dismissReview('a');
    expect(h.meta.a).toBeUndefined();
  });
});

describe('chart-only songs', () => {
  it('are upgraded only with a re-picked file (runNow with audio)', async () => {
    const h = harness([song('a', { audio: undefined })]);
    await h.q.refresh();
    await settle();
    expect(h.live()).toHaveLength(0);
    expect(h.q.shouldOfferUpgrade(h.songs.get('a')!)).toBe(false);
    const picked = new Blob(['a']);
    h.blobId.set(picked, 'a');
    const r = h.q.runNow('a', { audio: picked });
    await settle();
    expect(h.live()[0].audio).toBe(picked);
    h.live()[0].resolve(fresh());
    expect(await r).toMatchObject({ status: 'upgraded' });
    expect(h.songs.get('a')!.chart.version).toBe(V);
  });
});

describe('the Play interstitial', () => {
  it('is offered once per session for outdated songs with audio, not while backing off', async () => {
    const h = harness([song('a'), song('b')], { b: { failVersion: V, attempts: 1, retryAt: 2_000_000 } });
    await h.q.refresh();
    expect(h.q.shouldOfferUpgrade(h.songs.get('a')!)).toBe(true);
    expect(h.q.shouldOfferUpgrade(h.songs.get('b')!)).toBe(false);
    h.q.skipOffer('a');
    expect(h.q.shouldOfferUpgrade(h.songs.get('a')!)).toBe(false);
    expect(h.q.shouldOfferUpgrade(song('c', { chart: chart([], V) }))).toBe(false);
  });
});

describe('estimates', () => {
  it('plan counts songs with audio and those that need the player', async () => {
    const h = harness([song('a'), song('b', { chart: chart([], V) }), song('c', { audio: undefined }), song('yt:d', { source: 'youtube', audio: undefined })]);
    const p = await h.q.plan();
    expect(p).toMatchObject({ count: 2, chartOnly: 1, youtube: 1 });
    expect(p.seconds).toBeGreaterThan(0);
  });
});
