/**
 * PlayEngine — drives one run: song time (from a Transport), scoring and the
 * highway. Framework-free; the React layer subscribes via callbacks and
 * forwards input. Per-frame values go straight to CSS variables on `root`.
 *
 * The Transport decides where time comes from: Web Audio for files
 * (BufferTransport / DualRateTransport, which hands over to a pitch-preserving
 * media element below 100%), the YouTube player + VideoClock (YouTubeTransport),
 * or a backing track with the muted video following it (SyncedVideoTransport).
 */
import { sfx } from '../../audio/sfx';
import type { Judgement, LevelChart, PlayTrack, ScoreSummary } from '../../types';
import { pulseFromPhase } from '../../ui/beat';
import type { RegisterResult } from '../../game/scoring';
import { GameSession, Highway3D, type Judged } from './gameBridge';
import type { InputClock, InputSource } from './input';
import { isTrackSwitchable } from './mediaTransport';
import { stepRate } from './rates';
import type { Transport } from './transport';
import {
  applyLatency,
  beatPhaseAt,
  chordWindowAt,
  countdownDigit,
  inputSongTime,
  isComboMilestone,
  loopJumpTarget,
  MIN_LOOP,
  type LoopRegion,
} from './timing';

/** `waiting` = the media stalled (YouTube ad / buffering): the game clock is frozen until it plays again. */
export type EngineState = 'countin' | 'playing' | 'paused' | 'resuming' | 'waiting' | 'finished';

export interface HudState {
  score: number;
  combo: number;
  multiplier: number;
  crowd: number;
  zeroMeter: number;
  zeroActive: boolean;
  current: string | null;
  next: string | null;
  /** The next chord change is about one beat away (diagram pulses). */
  changeSoon: boolean;
}

export interface PracticeState {
  speed: number;
  loop: LoopRegion;
  /** True once speed < 100% or a loop was used: no best score is saved. */
  practice: boolean;
  /** Rates on offer (null = any 5% step) and whether slow rates keep the pitch. */
  rates: readonly number[] | null;
  pitchPreserved: boolean;
  /**
   * Stage 4: which audio plays when the song has a backing track ('backing' = guitar removed,
   * 'original' = the file / the video's own sound). null = no backing track for this song.
   */
  track: PlayTrack | null;
}

export interface EngineCallbacks {
  onState(s: EngineState): void;
  onHud(h: HudState): void;
  onJudgement(j: Judgement, callouts: RegisterResult['callouts']): void;
  onCountdown(d: 3 | 2 | 1 | 0 | null): void;
  onPractice(p: PracticeState): void;
  onFinish(summary: ScoreSummary, practice: boolean): void;
}

export interface EngineOptions {
  /** Owned by the engine from here on (disposed with it). */
  transport: Transport;
  /** Pre-built level: `chords` drive the diagrams, `strums` are scored. */
  level: LevelChart;
  beats: number[];
  bpm: number;
  duration: number;
  canvas: HTMLCanvasElement | null;
  root: HTMLElement;
  colorBlind: boolean;
  reducedMotion: boolean;
  theme: string;
  latencyOffsetMs: number;
  callbacks: EngineCallbacks;
}

/** Real seconds of 3-2-1 before the song / after a resume. */
const COUNT_IN = 3;
/** Shorter count back in after the media stalled (ad / buffering). */
const STALL_COUNT_IN = 2;
/** A stall must last this long (ms) before the game freezes (rides out tiny hiccups). */
const STALL_GRACE_MS = 350;
/** After a loop jump, ignore the loop end briefly (the video reports the old time for a frame or two). */
const LOOP_GUARD_MS = 500;

export class PlayEngine {
  private readonly o: EngineOptions;
  private readonly t: Transport;
  private readonly session: GameSession;
  private readonly highway: Highway3D | null = null;
  private readonly times: number[];
  private readonly offEnded: () => void;
  private raf = 0;
  /** performance.now() when a wall-clock count-in ends (transports without lead-in); 0 = none. */
  private countEnd = 0;
  private stallSince = 0;
  private loopGuardUntil = 0;
  private state: EngineState = 'countin';
  private pausedAt = 0;
  private resumeAt = 0;
  private countdown: 3 | 2 | 1 | 0 | null = null;
  private hud: HudState | null = null;
  private speed = 1;
  private loop: LoopRegion = { a: null, b: null, on: false };
  private practice = false;
  private latencyMs: number;
  /** Song seconds per beat (for the "change coming" cue). */
  private readonly beatPeriod: number;
  private readonly inputOffs = new Set<() => void>();
  readonly webgl: boolean;
  /** What input sources need to time-stamp strums (see input.ts). */
  readonly inputClock: InputClock = {
    songNow: () => this.songTime(),
    rate: () => this.speed,
    latencyMs: () => this.latencyMs,
    accepting: () => this.state === 'playing' || this.state === 'countin',
  };

  constructor(o: EngineOptions) {
    this.o = o;
    this.latencyMs = o.latencyOffsetMs;
    this.times = o.level.chords.map((e) => e.time);
    this.beatPeriod = o.bpm > 0 && Number.isFinite(o.bpm) ? 60 / o.bpm : 0.5;
    this.t = o.transport;
    this.speed = this.t.rate;
    this.session = new GameSession(o.level);
    this.offEnded = this.t.onEnded(() => {
      if (this.state === 'playing' || this.state === 'waiting') this.finish();
    });
    if (o.canvas) {
      const hw = new Highway3D(o.canvas, { colorBlind: o.colorBlind, reducedMotion: o.reducedMotion, theme: o.theme });
      if (hw.available) {
        hw.setLevel(o.level);
        this.highway = hw;
      } else hw.dispose();
    }
    this.webgl = this.highway !== null;
  }

  /** Begin with a count-in: the highway scrolls in while 3-2-1 plays. */
  start(): void {
    if (this.t.leadIn) {
      this.t.play(-COUNT_IN * this.speed);
    } else {
      // Video: hold it paused at 0 while the highway scrolls in, then play.
      this.t.pause();
      this.t.seek(0);
      this.countEnd = performance.now() + COUNT_IN * 1000;
    }
    this.setState('countin');
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Current song time (seconds; negative during the count-in). Used to open the chord editor at this spot. */
  get position(): number {
    return this.songTime();
  }

  get currentState(): EngineState {
    return this.state;
  }

  private setState(s: EngineState): void {
    if (this.state === s) return;
    this.state = s;
    this.o.callbacks.onState(s);
  }

  private songTime(): number {
    switch (this.state) {
      case 'paused':
      case 'resuming':
      case 'waiting':
      case 'finished':
        return this.pausedAt;
      case 'countin':
        if (this.countEnd > 0) return (-Math.max(0, this.countEnd - performance.now()) / 1000) * this.speed;
        break;
    }
    return this.t.now();
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const t = this.songTime();
    const phase = beatPhaseAt(this.o.beats, t);
    this.highway?.update(t, phase);
    const root = this.o.root.style;
    root.setProperty('--beat', this.o.reducedMotion ? '0' : pulseFromPhase(phase).toFixed(3));
    root.setProperty('--progress', Math.min(1, Math.max(0, t / this.o.duration)).toFixed(4));

    if (this.state === 'resuming') {
      const left = (this.resumeAt - now) / 1000;
      this.setCountdown(countdownDigit(left + 0.0001, 0) ?? null);
      if (left <= 0) {
        this.setCountdown(null);
        this.stallSince = 0;
        this.t.play(this.pausedAt);
        this.setState('playing');
      }
      return;
    }
    if (this.state === 'waiting') {
      // Let the ad / buffering run its course; once the video moves again,
      // hold it and count back in from where the game froze.
      if (!this.t.stalled) {
        this.t.pause();
        this.resumeAt = now + STALL_COUNT_IN * 1000;
        this.setState('resuming');
      }
      return;
    }
    if (this.state !== 'countin' && this.state !== 'playing') return;

    if (this.state === 'countin') {
      if (this.countEnd > 0 && now >= this.countEnd) {
        this.countEnd = 0;
        this.t.play(0);
      }
      this.setCountdown(countdownDigit(-t / this.speed));
      if (t >= 0 && this.countEnd === 0) this.setState('playing');
    } else if (this.countdown !== null) {
      this.setCountdown(countdownDigit(-t / this.speed));
    }

    if (this.state === 'playing' && this.t.stalled) {
      if (!this.stallSince) this.stallSince = now;
      else if (now - this.stallSince >= STALL_GRACE_MS) {
        this.pausedAt = Math.max(0, t);
        this.stallSince = 0;
        this.setCountdown(null);
        this.setState('waiting');
        return;
      }
    } else this.stallSince = 0;

    for (const j of this.session.advance(t)) this.feedback(j);

    const jump = now >= this.loopGuardUntil ? loopJumpTarget(this.loop, t) : null;
    if (jump !== null) {
      this.session.rearmFrom(jump);
      this.highway?.resetJudgements();
      this.t.seek(jump);
      this.loopGuardUntil = now + LOOP_GUARD_MS;
    } else if (t >= this.o.duration + 0.4) {
      this.finish();
      return;
    }

    const w = chordWindowAt(this.o.level.chords, this.times, t);
    root.setProperty('--approach', w.next ? Math.max(0, Math.min(1, 1 - w.nextIn / 2)).toFixed(3) : '0');
    this.pushHud(w.current?.chord ?? null, w.next?.chord ?? null, w.next !== null && w.nextIn <= this.beatPeriod && w.nextIn > 0);
  };

  private setCountdown(d: 3 | 2 | 1 | 0 | null): void {
    if (d === this.countdown) return;
    this.countdown = d;
    if (d !== null) sfx.play(d === 0 ? 'go' : 'count', 0.8);
    this.o.callbacks.onCountdown(d);
  }

  private pushHud(current: string | null, next: string | null, changeSoon: boolean): void {
    const k = this.session.keeper;
    const h: HudState = {
      score: k.score,
      combo: k.combo,
      multiplier: k.multiplier,
      crowd: k.crowd,
      zeroMeter: k.zeroMeter,
      zeroActive: k.isZeroActive,
      current,
      next,
      changeSoon,
    };
    const p = this.hud;
    if (
      p &&
      p.score === h.score &&
      p.combo === h.combo &&
      p.multiplier === h.multiplier &&
      p.crowd === h.crowd &&
      p.zeroMeter === h.zeroMeter &&
      p.zeroActive === h.zeroActive &&
      p.current === h.current &&
      p.next === h.next &&
      p.changeSoon === h.changeSoon
    )
      return;
    this.hud = h;
    this.o.callbacks.onHud(h);
  }

  private feedback(j: Judged): void {
    const { judgement, result } = j;
    const hw = this.highway;
    hw?.markJudged(j.index, judgement, j.change);
    hw?.flash(judgement);
    hw?.setCombo(result.combo, result.multiplier);
    hw?.setOverdrive(result.zeroActive);
    if (result.zeroEnded) sfx.play('zeroOff', 0.7);
    if (judgement === 'perfect') sfx.play('perfect', 0.45);
    else if (judgement === 'good') sfx.play('hit', 0.45);
    else sfx.play('miss', 0.5);
    if (result.multiplierUp) sfx.play('combo', 0.6);
    if (judgement !== 'miss' && isComboMilestone(result.combo)) hw?.shake(result.combo >= 50 ? 0.6 : 0.35);
    this.o.callbacks.onJudgement(judgement, result.callouts);
  }

  /** Player strummed (tap path). `eventTimeStamp` = DOM event.timeStamp, used to back-date the input. */
  strum(eventTimeStamp?: number): void {
    if (this.state !== 'playing' && this.state !== 'countin') return;
    const raw = inputSongTime(this.songTime(), performance.now(), eventTimeStamp, this.speed);
    this.strumAt(applyLatency(raw, this.latencyMs, this.speed));
  }

  /**
   * A strum at song time `songTime` (latency already applied by the input
   * source). `chordOk`: mic chord check result; undefined = tap (timing only).
   */
  strumAt(songTime: number, chordOk?: boolean): void {
    if (this.state !== 'playing' && this.state !== 'countin') return;
    const j = this.session.strum(songTime, chordOk);
    if (j) this.feedback(j);
    else sfx.play('click', 0.25);
  }

  /** Feed strums from an input source (tap or mic) into this run. Returns a detach function. */
  attachInput(src: InputSource): () => void {
    const off = src.onStrum((t, ok) => this.strumAt(t, ok));
    this.inputOffs.add(off);
    return () => {
      off();
      this.inputOffs.delete(off);
    };
  }

  /** Good window half-width (s) of this level. */
  get goodWindow(): number {
    return this.session.goodWindow;
  }

  /** Spend a full Zero meter (Zero Mode = double points for a while). */
  activateZero(): void {
    if (this.state !== 'playing') return;
    if (this.session.keeper.activateZero()) {
      this.highway?.setOverdrive(true);
      sfx.play('zeroOn', 0.9);
      this.highway?.shake(0.5);
    }
  }

  pause(): void {
    if (this.state === 'paused' || this.state === 'finished') return;
    // 'resuming' / 'waiting' already hold the frozen position.
    if (this.state === 'playing' || this.state === 'countin') this.pausedAt = Math.max(0, this.songTime());
    this.countEnd = 0;
    this.stallSince = 0;
    this.t.pause();
    this.setCountdown(null);
    this.setState('paused');
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.resumeAt = performance.now() + COUNT_IN * 1000;
    this.setState('resuming');
  }

  private finish(): void {
    this.pausedAt = this.t.now();
    this.t.pause();
    this.setState('finished');
    for (const j of this.session.finish()) this.highway?.markJudged(j.index, j.judgement);
    this.o.callbacks.onFinish(this.session.summary(), this.practice);
  }

  // ---------- practice ----------

  private emitPractice(): void {
    this.o.callbacks.onPractice(this.practiceState());
  }

  practiceState(): PracticeState {
    const t = this.t;
    const track = isTrackSwitchable(t) && t.hasBacking ? t.track : null;
    return { speed: this.speed, loop: { ...this.loop }, practice: this.practice, rates: t.rates, pitchPreserved: t.pitchPreserved, track };
  }

  /** Stage 4: hear the backing track (guitar removed) or the original audio. Doesn't affect scoring. */
  setTrack(track: PlayTrack): void {
    const t = this.t;
    if (!isTrackSwitchable(t) || !t.hasBacking || t.track === track) return;
    t.setTrack(track);
    this.emitPractice();
  }

  /** Request a practice speed (0.5–1). The transport may snap it (YouTube); the HUD shows the real rate. */
  setSpeed(r: number): void {
    const req = Math.min(1, Math.max(0.5, Math.round(r * 100) / 100));
    if (req === this.speed) return;
    const s = this.t.setRate(req);
    if (s !== this.speed) {
      if (s < 1) this.practice = true;
      this.speed = s;
    }
    this.emitPractice();
  }

  /** One step slower / faster through the rates the transport offers. */
  stepSpeed(delta: -1 | 1): void {
    this.setSpeed(stepRate(this.speed, delta, this.t.rates));
  }

  getSpeed(): number {
    return this.speed;
  }

  setLoopA(): void {
    const t = Math.max(0, this.songTime());
    this.loop = { a: t, b: this.loop.b !== null && this.loop.b > t + MIN_LOOP ? this.loop.b : null, on: false };
    if (this.loop.b !== null) this.loop.on = true;
    this.markLoopUsed();
  }

  setLoopB(): void {
    const t = this.songTime();
    const a = this.loop.a ?? 0;
    if (t < a + MIN_LOOP) return;
    this.loop = { a, b: t, on: true };
    this.markLoopUsed();
  }

  toggleLoop(): void {
    if (this.loop.a === null || this.loop.b === null) return;
    this.loop = { ...this.loop, on: !this.loop.on };
    this.markLoopUsed();
  }

  clearLoop(): void {
    this.loop = { a: null, b: null, on: false };
    this.emitPractice();
  }

  private markLoopUsed(): void {
    if (this.loop.on) this.practice = true;
    this.emitPractice();
  }

  setMusicVolume(v: number): void {
    this.t.setVolume(v);
  }

  setLatency(ms: number): void {
    this.latencyMs = ms;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    for (const off of [...this.inputOffs]) off();
    this.inputOffs.clear();
    this.offEnded();
    this.t.dispose();
    this.highway?.dispose();
  }
}
