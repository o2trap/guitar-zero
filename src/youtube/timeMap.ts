/**
 * Capture timeline (pure): turns gated audio blocks into one analysable buffer plus a map from
 * positions in that buffer ("capture seconds") to SONG time.
 *
 * Anchoring. Each block carries the song time `player.getCurrentTime()` sampled when the block
 * reached the main thread. That song time is AHEAD of the audio in the block by
 *   rate x (arrivalDelay + captureLatency)
 * where `arrivalDelay` is the measured AudioContext time between the block's last sample leaving
 * the worklet and the anchor sample, and `captureLatency` (configurable, default 0.1 s of context
 * time) approximates player -> tab capture -> MediaStream -> worklet. It is an approximation: a
 * constant error here shifts the whole chart, which the user corrects with the latency offset
 * setting.
 *
 * Within a segment, capture position and song time are linear with slope = playback rate, so each
 * block yields an estimate of the segment's song start; we take the median (robust to jitter in
 * getCurrentTime and in message delivery). Long segments are split into chunks of at most
 * `chunkSec` capture seconds with their own median, which absorbs slow clock drift.
 *
 * Probation. Accepted blocks are committed only once `holdSec` of newer accepted audio follows
 * them. A `suspect` drop (late-detected ad/stall) discards the uncommitted blocks; a clean drop
 * (pause/buffering/seek/end, reported promptly) commits them except the last `cleanTrimSec`.
 * Every drop ends the current segment.
 *
 * Build. Segments are ordered by song time and overlaps (from re-seeking to fill gaps, or the user
 * seeking back) are trimmed so each song instant appears once; the result is concatenated in song
 * order.
 */

export interface TimeSegment {
  /** Start in the concatenated capture buffer (seconds). */
  captureStart: number;
  /** Length in capture seconds. */
  duration: number;
  /** Song time of `captureStart`. */
  songStart: number;
  /** Song seconds per capture second. */
  rate: number;
}

/** Piecewise-linear map from capture seconds to song seconds. */
export class TimeMap {
  readonly segments: readonly TimeSegment[];

  constructor(segments: readonly TimeSegment[]) {
    this.segments = [...segments].sort((a, b) => a.captureStart - b.captureStart);
  }

  get captureDuration(): number {
    const last = this.segments[this.segments.length - 1];
    return last ? last.captureStart + last.duration : 0;
  }

  /**
   * Song time of a capture position. Positions exactly on a seam belong to the later segment
   * (`bias: 'start'`, default) or the earlier one (`bias: 'end'`, for event end times). Outside
   * the buffer the nearest segment is extrapolated.
   */
  toSongTime(captureSeconds: number, bias: 'start' | 'end' = 'start'): number {
    const seg = this.segmentAt(captureSeconds, bias);
    if (!seg) return captureSeconds;
    return seg.songStart + seg.rate * (captureSeconds - seg.captureStart);
  }

  /** Index of the segment containing a capture position (see `toSongTime` for the bias), or -1 if empty. */
  indexAt(captureSeconds: number, bias: 'start' | 'end' = 'start'): number {
    const segs = this.segments;
    if (segs.length === 0) return -1;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const start = segs[mid].captureStart;
      if (bias === 'start' ? start <= captureSeconds : start < captureSeconds) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  segmentAt(captureSeconds: number, bias: 'start' | 'end' = 'start'): TimeSegment | null {
    const i = this.indexAt(captureSeconds, bias);
    return i < 0 ? null : this.segments[i];
  }

  /** Song intervals covered by captured audio, merged, sorted. */
  songRanges(mergeGap = 1e-3): Array<[number, number]> {
    return mergeRanges(
      this.segments.map((s) => [s.songStart, s.songStart + s.rate * s.duration] as [number, number]),
      mergeGap,
    );
  }
}

export interface CapturedBlock {
  /** Mono samples at the timeline's sample rate. */
  samples: Float32Array;
  /** `player.getCurrentTime()` sampled when the block arrived. */
  songTime: number;
  /** Playback rate in effect (song seconds per context second). */
  rate: number;
  /** Context seconds between the block's last sample and the anchor sample (>= 0). Default 0. */
  arrivalDelaySec?: number;
}

export interface CaptureTimelineOptions {
  sampleRate: number;
  /** Player -> worklet latency in context seconds (see file header). Default 0.1. */
  captureLatencySec?: number;
  /** Probation: context seconds of newer accepted audio needed to commit a block. Default 1. */
  holdSec?: number;
  /** On a clean drop, uncommitted audio this close (context s) to the drop is discarded. Default 0.1. */
  cleanTrimSec?: number;
  /** A block whose song-start estimate differs from the segment's by more than this (song s) starts a new segment. Default 0.25. */
  discontinuitySec?: number;
  /** Segments shorter than this (capture s) are discarded at build time. Default 0.25. */
  minSegmentSec?: number;
  /** Max capture seconds per median chunk. Default 20. */
  chunkSec?: number;
}

export const DEFAULT_CAPTURE_LATENCY_SEC = 0.1;

export interface GateVerdict {
  accept: boolean;
  /** Late-detected anomaly: discard uncommitted audio. */
  suspect?: boolean;
  /** Song time jumped: start a new segment. */
  discontinuity?: boolean;
}

export interface CapturedAudio {
  samples: Float32Array;
  sampleRate: number;
  map: TimeMap;
}

interface PendingBlock {
  samples: Float32Array;
  rate: number;
  /** Estimated song time of the block's last sample. */
  songAtEnd: number;
}

interface Segment {
  rate: number;
  blocks: Float32Array[];
  /** Per block: capture position (samples, within the segment) of the block's end. */
  ends: number[];
  /** Per block: estimated song time at the segment start. */
  estimates: number[];
  length: number;
}

export class CaptureTimeline {
  readonly sampleRate: number;
  readonly captureLatencySec: number;
  private readonly holdSec: number;
  private readonly cleanTrimSec: number;
  private readonly discontinuitySec: number;
  private readonly minSegmentSec: number;
  private readonly chunkSec: number;

  private pending: PendingBlock[] = [];
  private pendingFrames = 0;
  private current: Segment | null = null;
  private readonly segments: Segment[] = [];
  private _acceptedFrames = 0;
  private _droppedFrames = 0;

  constructor(opts: CaptureTimelineOptions) {
    if (!(opts.sampleRate > 0)) throw new RangeError('sampleRate must be > 0');
    this.sampleRate = opts.sampleRate;
    this.captureLatencySec = opts.captureLatencySec ?? DEFAULT_CAPTURE_LATENCY_SEC;
    this.holdSec = opts.holdSec ?? 1;
    this.cleanTrimSec = opts.cleanTrimSec ?? 0.1;
    this.discontinuitySec = opts.discontinuitySec ?? 0.25;
    this.minSegmentSec = opts.minSegmentSec ?? 0.25;
    this.chunkSec = opts.chunkSec ?? 20;
  }

  /** Seconds of audio committed so far. */
  get acceptedSeconds(): number {
    return this._acceptedFrames / this.sampleRate;
  }

  /** Seconds of audio dropped so far (gated out, discarded on probation or trimmed). */
  get droppedSeconds(): number {
    return this._droppedFrames / this.sampleRate;
  }

  /** Number of segments (including the open one). */
  get segmentCount(): number {
    return this.segments.length + (this.current ? 1 : 0);
  }

  /** Feed one block with the gate's verdict for it. */
  push(block: CapturedBlock, verdict: GateVerdict): void {
    const n = block.samples.length;
    if (n === 0) return;
    if (!verdict.accept) {
      this._droppedFrames += n;
      this.drop(!!verdict.suspect);
      return;
    }
    if (verdict.discontinuity) this.drop(false);
    const delay = Math.max(0, block.arrivalDelaySec ?? 0);
    this.pending.push({
      samples: block.samples,
      rate: block.rate,
      songAtEnd: block.songTime - block.rate * (delay + this.captureLatencySec),
    });
    this.pendingFrames += n;
    const hold = this.holdSec * this.sampleRate;
    while (this.pending.length > 0 && this.pendingFrames - this.pending[0].samples.length >= hold) {
      const b = this.pending.shift()!;
      this.pendingFrames -= b.samples.length;
      this.commit(b);
    }
  }

  /** End the current segment. `suspect`: discard uncommitted audio; else commit all but the trailing `cleanTrimSec`. */
  drop(suspect: boolean): void {
    if (suspect) {
      this._droppedFrames += this.pendingFrames;
    } else {
      const trim = this.cleanTrimSec * this.sampleRate;
      let kept = this.pendingFrames;
      let i = this.pending.length;
      while (i > 0 && this.pendingFrames - kept < trim) {
        i--;
        kept -= this.pending[i].samples.length;
      }
      for (let k = 0; k < i; k++) this.commit(this.pending[k]);
      this._droppedFrames += this.pendingFrames - kept;
    }
    this.pending = [];
    this.pendingFrames = 0;
    this.closeSegment();
  }

  /** Commit everything still on probation (call when capture ends cleanly). */
  flush(): void {
    for (const b of this.pending) this.commit(b);
    this.pending = [];
    this.pendingFrames = 0;
    this.closeSegment();
  }

  /** Song intervals covered by committed audio (live estimate). */
  songRanges(): Array<[number, number]> {
    const all = [...this.segments, ...(this.current ? [this.current] : [])];
    return mergeRanges(
      all
        .filter((s) => s.length > 0)
        .map((s) => {
          const start = median(s.estimates);
          return [start, start + (s.rate * s.length) / this.sampleRate] as [number, number];
        }),
      0.05,
    );
  }

  /** Fraction (0..1) of [0, duration] covered by committed audio. */
  coverage(duration: number): number {
    return coverageOf(this.songRanges(), duration);
  }

  /** Uncovered song intervals in [0, duration] of at least `minGapSec`. */
  gaps(duration: number, minGapSec = 0): Array<[number, number]> {
    return gapsOf(this.songRanges(), duration, minGapSec);
  }

  /** Concatenate committed audio in song order (overlaps trimmed) and build the time map. */
  build(): CapturedAudio {
    const sr = this.sampleRate;
    const pieces: Array<{ samples: Float32Array; songStart: number; rate: number }> = [];
    const all = [...this.segments, ...(this.current ? [this.current] : [])];
    for (const seg of all) {
      if (seg.length < this.minSegmentSec * sr) continue;
      const data = concat(seg.blocks, seg.length);
      const chunk = Math.max(1, Math.round(this.chunkSec * sr));
      // Split into chunks; each chunk's song start is the median over its own blocks.
      for (let start = 0; start < seg.length; ) {
        let end = Math.min(seg.length, start + chunk);
        if (seg.length - end < chunk / 2) end = seg.length;
        const ests: number[] = [];
        for (let b = 0; b < seg.ends.length; b++) {
          if (seg.ends[b] > start && seg.ends[b] <= end) ests.push(seg.estimates[b]);
        }
        const segStartSong = ests.length ? median(ests) : median(seg.estimates);
        pieces.push({
          samples: data.subarray(start, end),
          songStart: segStartSong + (seg.rate * start) / sr,
          rate: seg.rate,
        });
        start = end;
      }
    }

    pieces.sort((a, b) => a.songStart - b.songStart);
    const kept: Array<{ samples: Float32Array; songStart: number; rate: number }> = [];
    let coverEnd = -Infinity;
    for (const p of pieces) {
      const songEnd = p.songStart + (p.rate * p.samples.length) / sr;
      if (songEnd <= coverEnd + 1e-6) continue;
      let { samples, songStart } = p;
      if (songStart < coverEnd) {
        const skip = Math.ceil(((coverEnd - songStart) / p.rate) * sr);
        samples = samples.subarray(skip);
        songStart += (p.rate * skip) / sr;
      }
      if (samples.length === 0) continue;
      kept.push({ samples, songStart, rate: p.rate });
      coverEnd = songEnd;
    }

    const total = kept.reduce((n, p) => n + p.samples.length, 0);
    const out = new Float32Array(total);
    const segs: TimeSegment[] = [];
    let pos = 0;
    for (const p of kept) {
      out.set(p.samples, pos);
      segs.push({ captureStart: pos / sr, duration: p.samples.length / sr, songStart: p.songStart, rate: p.rate });
      pos += p.samples.length;
    }
    return { samples: out, sampleRate: sr, map: new TimeMap(segs) };
  }

  private commit(b: PendingBlock): void {
    let seg = this.current;
    const n = b.samples.length;
    if (seg && seg.rate !== b.rate) {
      this.closeSegment();
      seg = null;
    }
    if (seg && seg.estimates.length >= 2) {
      const est = b.songAtEnd - (b.rate * (seg.length + n)) / this.sampleRate;
      const recent = seg.estimates.slice(-32);
      if (Math.abs(est - median(recent)) > this.discontinuitySec) {
        this.closeSegment();
        seg = null;
      }
    }
    if (!seg) {
      seg = { rate: b.rate, blocks: [], ends: [], estimates: [], length: 0 };
      this.current = seg;
    }
    seg.blocks.push(b.samples);
    seg.length += n;
    seg.ends.push(seg.length);
    seg.estimates.push(b.songAtEnd - (b.rate * seg.length) / this.sampleRate);
    this._acceptedFrames += n;
  }

  private closeSegment(): void {
    if (this.current && this.current.length > 0) this.segments.push(this.current);
    this.current = null;
  }
}

/* ----------------------------------------- helpers ----------------------------------------- */

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function concat(blocks: Float32Array[], length: number): Float32Array {
  const out = new Float32Array(length);
  let pos = 0;
  for (const b of blocks) {
    out.set(b, pos);
    pos += b.length;
  }
  return out;
}

export function mergeRanges(ranges: Array<[number, number]>, mergeGap = 0): Array<[number, number]> {
  const sorted = ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + mergeGap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function coverageOf(ranges: Array<[number, number]>, duration: number): number {
  if (!(duration > 0)) return 0;
  let covered = 0;
  for (const [a, b] of ranges) covered += Math.max(0, Math.min(duration, b) - Math.max(0, a));
  return Math.min(1, covered / duration);
}

export function gapsOf(ranges: Array<[number, number]>, duration: number, minGapSec = 0): Array<[number, number]> {
  const gaps: Array<[number, number]> = [];
  let t = 0;
  for (const [a, b] of mergeRanges(ranges)) {
    if (a > t && Math.min(a, duration) - t >= minGapSec && t < duration) gaps.push([t, Math.min(a, duration)]);
    t = Math.max(t, b);
  }
  if (duration - t >= minGapSec && t < duration) gaps.push([t, duration]);
  return gaps.filter(([a, b]) => b - a > 0 && b - a >= minGapSec);
}
