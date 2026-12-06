/**
 * DEV ONLY — fake YouTube player / tab capture / quick scan so the stage-2
 * screens can be clicked through (and screenshotted) without YouTube, a share
 * prompt or a network. Loaded from main.tsx behind `import.meta.env.DEV` and
 * `?mock-youtube`, so it is never part of a production build.
 *
 * Query options:
 *   ?mock-youtube                → everything works
 *   ?mock-youtube=unsupported    → browser "can't" capture tabs
 *   ?mock-youtube=denied|no-audio|wrong-surface → share prompt fails that way
 *   ?mock-youtube=stop-share     → sharing "stops" (Chrome bar) 3 s into the scan
 *   ?mock-youtube=no-suppress    → browser can't mute the tab while capturing (2x warning)
 *   ?mock-youtube=embed-blocked  → the player fails with YtError('embed-blocked')
 *   &mock-error=12               → play mode: the player reports 'not-found' 12 s in
 *   &mock-fast=8                 → scan runs 8x faster than real time
 *   &mock-hold=0.42              → scan progress stops at 42% (screenshots)
 *   &mock-ad=20                  → play mode: an "ad" stalls the video at 20 s for 4 s
 *
 * Stage 4: the scan also runs as the 1x capture of a FULL scan (`options.targetRate: 1`); it then
 * hands a synthetic capture (with an "ad" gap) to `options.onCaptured`. Combine with `&mock-stems`
 * (src/screens/stems/devStemsMock.ts) for the separation side.
 */
import { buildAllLevels } from '../../analysis/difficulty';
import type { BeatInfo, Chart, ChordEvent } from '../../types';
import { TimeMap, type CapturedAudio } from '../../youtube/timeMap';
import { withStallDetection, YT_STATE } from '../play/transport';
import { setYouTubeDeps, type Capture, type Player, type ScanProgress } from './ytBridge';

const MOCK_TITLE = 'The Mock Band - Neon Highway (Official Video)';
const MOCK_DURATION = 96;
const BPM = 100;

function q(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

function num(name: string, fallback: number): number {
  const v = Number(q(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

class MockPlayer {
  private pos = 0;
  private anchor = 0;
  private rate = 1;
  private state: number = YT_STATE.CUED;
  private muted = false;
  private readonly listeners = new Set<(s: number) => void>();
  private raf = 0;
  private readonly root: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly rateEl: HTMLElement;
  /** Real-time multiplier for scans (mock-fast). */
  speedup = 1;
  /** Song-time window [at, at + realSeconds] that behaves like an ad (time frozen while "playing"). */
  ad: { at: number; real: number; until: number } | null = null;
  inAd = false;

  constructor(el: HTMLElement, readonly videoId: string) {
    this.root = document.createElement('div');
    this.root.className = 'gz-mock-video';
    this.root.innerHTML = `
      <div class="gz-mock-video__bars">${'<span></span>'.repeat(14)}</div>
      <div class="gz-mock-video__label">MOCK VIDEO<small>${videoId} · dev only, not YouTube</small></div>
      <div class="gz-mock-video__ad">Ad · 0:04</div>
      <div class="gz-mock-video__foot"><span class="gz-mock-video__time">0:00</span><span class="gz-mock-video__rate"></span></div>`;
    el.appendChild(this.root);
    this.clockEl = this.root.querySelector('.gz-mock-video__time') as HTMLElement;
    this.rateEl = this.root.querySelector('.gz-mock-video__rate') as HTMLElement;
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      const t = this.getCurrentTime();
      const s = Math.floor(t);
      this.clockEl.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} / 1:36`;
      this.rateEl.textContent = `${this.rate}x${this.muted ? ' · muted' : ''}`;
      this.root.dataset.state = String(this.state);
      this.root.toggleAttribute('data-ad', this.inAd);
      if (this.state === YT_STATE.PLAYING && t >= MOCK_DURATION) {
        this.pos = MOCK_DURATION;
        this.setState(YT_STATE.ENDED);
      }
    };
    tick();
  }

  private setState(s: number): void {
    if (s === this.state) return;
    this.state = s;
    for (const cb of [...this.listeners]) cb(s);
  }

  getCurrentTime(): number {
    if (this.state !== YT_STATE.PLAYING) return this.pos;
    const now = performance.now();
    let t = this.pos + ((now - this.anchor) / 1000) * this.rate * this.speedup;
    const ad = this.ad;
    if (ad && t >= ad.at) {
      if (!ad.until) ad.until = now + ad.real * 1000;
      if (now < ad.until) {
        this.inAd = true;
        this.pos = ad.at;
        this.anchor = now;
        return ad.at;
      }
      this.inAd = false;
      this.ad = null;
      this.pos = ad.at;
      this.anchor = now;
      t = ad.at;
    }
    return Math.min(MOCK_DURATION, t);
  }

  getPlayerState(): number {
    return this.state;
  }
  getDuration(): number {
    return MOCK_DURATION;
  }
  getVideoTitle(): string {
    return MOCK_TITLE;
  }
  getAvailablePlaybackRates(): number[] {
    return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  }
  setPlaybackRate(r: number): void {
    this.pos = this.getCurrentTime();
    this.anchor = performance.now();
    this.rate = r;
  }
  playVideo(): void {
    if (this.state === YT_STATE.PLAYING) return;
    if (this.pos >= MOCK_DURATION) this.pos = 0;
    this.anchor = performance.now();
    this.setState(YT_STATE.PLAYING);
  }
  pauseVideo(): void {
    this.pos = this.getCurrentTime();
    if (this.state === YT_STATE.PLAYING) this.setState(YT_STATE.PAUSED);
  }
  seekTo(t: number): void {
    this.pos = Math.max(0, Math.min(MOCK_DURATION, t));
    this.anchor = performance.now();
  }
  mute(): void {
    this.muted = true;
  }
  unMute(): void {
    this.muted = false;
  }
  setVolume(): void {}
  private readonly errorCbs = new Set<(e: unknown) => void>();
  onError(cb: (e: unknown) => void): () => void {
    this.errorCbs.add(cb);
    return () => this.errorCbs.delete(cb);
  }
  failWith(code: string): void {
    this.pauseVideo();
    const err = Object.assign(new Error(`mock player error: ${code}`), { name: 'YtError', code });
    for (const cb of [...this.errorCbs]) cb(err);
  }
  onStateChange(cb: (s: number) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.listeners.clear();
    this.errorCbs.clear();
    this.root.remove();
  }
}

function mockChart(duration: number): Chart {
  const beatLen = 60 / BPM;
  const beats: number[] = [];
  for (let t = 0.5; t < duration; t += beatLen) beats.push(Math.round(t * 1000) / 1000);
  const prog = ['C', 'G', 'Am', 'F', 'C', 'G', 'F', 'G'];
  const chords: ChordEvent[] = [];
  const span = beatLen * 8;
  for (let i = 0, t = 0.5; t < duration - 1; i++, t += span) {
    chords.push({ time: t, duration: Math.min(span, duration - t), chord: prog[i % prog.length], strength: 0.8 });
  }
  const beat: BeatInfo = { bpm: BPM, beats, confidence: 0.9 };
  return { chords, beat, duration, levels: buildAllLevels(chords, beat, duration), version: 1 };
}

/**
 * A fake 1x capture of the mock song: a soft chord pad following the mock chart, at 22.05 kHz,
 * with the "ad" range (where the scan skipped audio) missing from the time map.
 */
function mockCapture(duration: number, gap: [number, number]): CapturedAudio {
  const sr = 22050;
  const chart = mockChart(duration);
  const freqs: Record<string, number[]> = { C: [261.6, 329.6, 392], G: [196, 246.9, 293.7], Am: [220, 261.6, 329.6], F: [174.6, 220, 261.6] };
  const piece = (from: number, to: number) => {
    const n = Math.round((to - from) * sr);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = from + i / sr;
      const ev = chart.chords.find((c) => t >= c.time && t < c.time + c.duration);
      const fs = ev ? freqs[ev.chord] ?? [] : [];
      let v = 0;
      for (const f of fs) v += Math.sin(2 * Math.PI * f * t);
      x[i] = 0.06 * v;
    }
    return x;
  };
  const a = piece(0, gap[0]);
  const b = piece(gap[1], duration);
  const samples = new Float32Array(a.length + b.length);
  samples.set(a);
  samples.set(b, a.length);
  const map = new TimeMap([
    { captureStart: 0, duration: a.length / sr, songStart: 0, rate: 1 },
    { captureStart: a.length / sr, duration: b.length / sr, songStart: gap[1], rate: 1 },
  ]);
  return { samples, sampleRate: sr, map };
}

function captureError(code: string): Error {
  return Object.assign(new Error(`mock capture error: ${code}`), { name: 'CaptureError', code });
}

const MOCK_CSS = `
.gz-mock-video{position:absolute;inset:0;overflow:hidden;font-family:var(--font-display);color:#fff;
  background:radial-gradient(circle at 30% 30%,#ff2bd6aa,transparent 55%),radial-gradient(circle at 75% 70%,#22e6ffaa,transparent 50%),linear-gradient(135deg,#2a0b52,#07020f)}
.gz-mock-video__bars{position:absolute;left:8%;right:8%;bottom:22%;height:38%;display:flex;align-items:flex-end;gap:3%}
.gz-mock-video__bars span{flex:1;height:30%;background:linear-gradient(to top,#b6ff2e,#22e6ff);border-radius:3px;opacity:.8;animation:gz-mock-eq .9s ease-in-out infinite alternate}
.gz-mock-video__bars span:nth-child(3n){animation-delay:-.3s}.gz-mock-video__bars span:nth-child(3n+1){animation-delay:-.6s}
.gz-mock-video[data-state="2"] .gz-mock-video__bars span,.gz-mock-video[data-state="5"] .gz-mock-video__bars span,.gz-mock-video[data-ad] .gz-mock-video__bars span{animation-play-state:paused}
@keyframes gz-mock-eq{to{height:95%}}
.gz-mock-video__label{position:absolute;top:14%;left:0;right:0;text-align:center;font-weight:900;letter-spacing:.2em;font-size:clamp(.8rem,2.4vw,1.4rem);text-shadow:0 0 12px #ff2bd6}
.gz-mock-video__label small{display:block;margin-top:4px;font-family:var(--font-body);font-weight:600;font-size:.6em;letter-spacing:.08em;opacity:.75}
.gz-mock-video__ad{display:none;position:absolute;left:10px;bottom:34px;padding:2px 8px;border-radius:4px;background:#ffcc00;color:#000;font-size:.7rem}
.gz-mock-video[data-ad] .gz-mock-video__ad{display:block}
.gz-mock-video__foot{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;padding:6px 10px;font-size:.7rem;background:linear-gradient(transparent,#000a)}
`;

export function installYouTubeMock(mode: string): void {
  console.info('[guitar-zero] YouTube MOCK active (dev only):', mode || 'ok');
  const style = document.createElement('style');
  style.textContent = MOCK_CSS;
  document.head.appendChild(style);
  const players = new WeakMap<object, MockPlayer>();

  setYouTubeDeps({
    getTabCaptureSupport: () =>
      mode === 'unsupported'
        ? { supported: false, reason: 'Mock: this browser has no tab audio capture (Firefox, Safari, iOS and Android can’t share a tab’s sound).' }
        : { supported: true, suppressLocalAudio: mode !== 'no-suppress' },

    createPlayer: async (el, videoId, opts) => {
      await new Promise((r) => setTimeout(r, 250));
      if (mode === 'embed-blocked') {
        throw Object.assign(new Error('mock: embedding disabled'), { name: 'YtError', code: 'embed-blocked' });
      }
      const p = new MockPlayer(el, videoId);
      const errAt = Number(q('mock-error'));
      if (Number.isFinite(errAt) && errAt > 0 && !opts.controls) {
        // Play mode only (the add flow's player has controls).
        const check = window.setInterval(() => {
          if (p.getCurrentTime() >= errAt) {
            window.clearInterval(check);
            p.failWith('not-found');
          }
        }, 200);
      }
      const adAt = Number(q('mock-ad'));
      if (Number.isFinite(adAt) && adAt > 0) p.ad = { at: adAt, real: 4, until: 0 };
      const handle = p as unknown as Player;
      players.set(handle, p);
      return handle;
    },

    startTabCapture: () => {
      if (mode === 'denied' || mode === 'no-audio' || mode === 'wrong-surface' || mode === 'unsupported') {
        return new Promise<Capture>((_, reject) => setTimeout(() => reject(captureError(mode)), 500));
      }
      const ended = new Set<() => void>();
      let stopped = false;
      const cap = {
        stream: null,
        audioTrack: null,
        stop: () => {
          stopped = true;
          ended.clear();
        },
        onEnded: (cb: () => void) => {
          ended.add(cb);
          return () => ended.delete(cb);
        },
      };
      if (mode === 'stop-share') {
        setTimeout(() => {
          if (!stopped) for (const cb of [...ended]) cb();
        }, 3500);
      }
      return new Promise<Capture>((r) => setTimeout(() => r(cap as unknown as Capture), 400));
    },

    runQuickScan: (player, _capture, onProgress, signal, options) =>
      new Promise<Chart>((resolve, reject) => {
        const p = players.get(player as unknown as object);
        if (!p) return reject(new Error('mock: unknown player'));
        const hold = Number(q('mock-hold'));
        const rate = options?.targetRate === 1 ? 1 : 2;
        p.speedup = num('mock-fast', 1);
        p.seekTo(0);
        p.setPlaybackRate(rate);
        p.ad = { at: MOCK_DURATION * 0.3, real: 1.5 / p.speedup, until: 0 };
        p.playVideo();
        let analysingSince = 0;
        const timer = window.setInterval(() => {
          let songTime = p.getCurrentTime();
          let phase: ScanProgress['phase'] = p.inAd ? 'paused-ad' : 'capturing';
          if (Number.isFinite(hold) && hold > 0 && songTime >= hold * MOCK_DURATION) {
            p.pauseVideo();
            songTime = hold * MOCK_DURATION;
            phase = 'capturing';
          }
          if (songTime >= MOCK_DURATION || p.getPlayerState() === YT_STATE.ENDED) {
            if (!analysingSince) analysingSince = performance.now();
            phase = 'analysing';
            songTime = MOCK_DURATION;
            if (performance.now() - analysingSince > 1500) {
              window.clearInterval(timer);
              p.speedup = 1;
              const adAt = MOCK_DURATION * 0.3;
              options?.onCaptured?.(mockCapture(MOCK_DURATION, [adAt - 0.6, adAt + 0.2]));
              resolve(mockChart(MOCK_DURATION));
              return;
            }
          }
          onProgress({ phase, songTime, duration: MOCK_DURATION, coverage: Math.min(1, songTime / MOCK_DURATION), rate, analysis: phase === 'analysing' ? Math.min(1, (performance.now() - analysingSince) / 1500) : undefined });
        }, 100);
        signal?.addEventListener('abort', () => {
          window.clearInterval(timer);
          p.speedup = 1;
          reject(new DOMException('Scan cancelled', 'AbortError'));
        });
      }),

    createVideoClock: (player) => {
      const p = players.get(player as unknown as object);
      if (!p) throw new Error('mock: unknown player');
      // Same stall detection as the real bridge; the mock's "ad" freezes time while PLAYING.
      return withStallDetection({ now: () => p.getCurrentTime() }, p);
    },
  });
}
