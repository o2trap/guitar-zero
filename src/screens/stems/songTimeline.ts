/**
 * Pure: lay captured tab audio out on the SONG timeline for stem separation (YouTube full scan).
 *
 * A 1x capture is a concatenation of segments (see youtube/timeMap.ts): each maps a stretch of
 * capture seconds to song seconds. Ads, buffering and missed bits are simply absent. The backing
 * track must line up with the song (play mode seeks it by song time), so here every output sample
 * i is the captured audio at song time i / outRate, and song ranges that were never captured are
 * SILENCE. Seams next to silence get a short fade so they don't click. Resampling (e.g. a 48 kHz
 * capture → 44.1 kHz for the separator) is linear interpolation, plenty for a backing track.
 */
import type { CapturedAudio } from '../../youtube/timeMap';

export interface SongTimelineOptions {
  /** Output sample rate. Default 44100 (what the separator works at). */
  outRate?: number;
  /** Fade in/out at edges next to silence (s). Default 0.005. */
  fadeSec?: number;
}

/** Song ranges [start, end) covered by a capture, merged (seams closer than 1 ms count as joined). */
export function coveredSongRanges(captured: CapturedAudio, duration: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const s of captured.map.segments) {
    const a = Math.max(0, s.songStart);
    const b = Math.min(duration, s.songStart + s.rate * s.duration);
    if (!(b > a)) continue;
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-3) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Mono song-timeline signal of `duration` seconds at `outRate`, silence where nothing was captured. */
export function renderSongTimeline(captured: CapturedAudio, duration: number, opts: SongTimelineOptions = {}): Float32Array {
  const outRate = opts.outRate ?? 44100;
  const fadeN = Math.max(0, Math.round((opts.fadeSec ?? 0.005) * outRate));
  const n = Math.max(0, Math.round(duration * outRate));
  const out = new Float32Array(n);
  const src = captured.samples;
  const inRate = captured.sampleRate;
  const last = src.length - 1;
  const segs = [...captured.map.segments].sort((x, y) => x.songStart - y.songStart);
  for (const s of segs) {
    if (!(s.rate > 0) || !(s.duration > 0)) continue;
    const songEnd = s.songStart + s.rate * s.duration;
    const i0 = Math.max(0, Math.ceil(s.songStart * outRate));
    const i1 = Math.min(n, Math.ceil(songEnd * outRate));
    for (let i = i0; i < i1; i++) {
      const cap = s.captureStart + (i / outRate - s.songStart) / s.rate;
      const x = cap * inRate;
      const k = Math.floor(x);
      if (k < 0 || k > last) continue;
      const f = x - k;
      out[i] = k < last ? src[k] * (1 - f) + src[k + 1] * f : src[k];
    }
  }
  if (fadeN > 0) {
    for (const [a, b] of coveredSongRanges(captured, duration)) {
      const i0 = Math.max(0, Math.ceil(a * outRate));
      const i1 = Math.min(n, Math.ceil(b * outRate));
      const len = i1 - i0;
      const f = Math.min(fadeN, Math.floor(len / 2));
      // No fade at the very start/end of the song (nothing to click against).
      if (i0 > 0) for (let j = 0; j < f; j++) out[i0 + j] *= j / f;
      if (i1 < n) for (let j = 0; j < f; j++) out[i1 - 1 - j] *= j / f;
    }
  }
  return out;
}
