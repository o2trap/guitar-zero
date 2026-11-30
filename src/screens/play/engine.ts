/**
 * PlayEngine — owns audio playback, the song clock, scoring and the highway
 * for one run. Framework-free; the React layer subscribes via callbacks and
 * forwards input. Per-frame values go straight to CSS variables on `root`.
 */
import { sfx } from '../../audio/sfx';
import type { Judgement, LevelChart, ScoreSummary } from '../../types';
import { pulseFromPhase } from '../../ui/beat';
import type { RegisterResult } from '../../game/scoring';
import { GameSession, Highway3D, SongClock, type Judged } from './gameBridge';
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

export type EngineState = 'countin' | 'playing' | 'paused' | 'resuming' | 'finished';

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
  ctx: AudioContext;
  buffer: AudioBuffer;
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
  musicVolume: number;
  latencyOffsetMs: number;
  callbacks: EngineCallbacks;
}

/** Real seconds of 3-2-1 before the song / after a resume. */
const COUNT_IN = 3;

export class PlayEngine {
  private readonly o: EngineOptions;
  private readonly clock: SongClock;
  private readonly session: GameSession;
  private readonly highway: Highway3D | null = null;
  private readonly gain: GainNode;
  private readonly times: number[];
  private src: AudioBufferSourceNode | null = null;
  private raf = 0;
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
  readonly webgl: boolean;

  constructor(o: EngineOptions) {
    this.o = o;
    this.latencyMs = o.latencyOffsetMs;
    this.times = o.level.chords.map((e) => e.time);
    this.beatPeriod = o.bpm > 0 && Number.isFinite(o.bpm) ? 60 / o.bpm : 0.5;
    this.clock = new SongClock(o.ctx);
    this.session = new GameSession(o.level);
    this.gain = o.ctx.createGain();
    this.gain.gain.value = o.musicVolume;
    this.gain.connect(o.ctx.destination);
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
    if (this.o.ctx.state === 'suspended') void this.o.ctx.resume().catch(() => undefined);
    this.playFrom(-COUNT_IN * this.speed);
    this.setState('countin');
    this.raf = requestAnimationFrame(this.frame);
  }

  get currentState(): EngineState {
    return this.state;
  }

  private setState(s: EngineState): void {
    if (this.state === s) return;
    this.state = s;
    this.o.callbacks.onState(s);
  }

  /** (Re)start audio + clock at song time `t` (negative = silent lead-in). */
  private playFrom(t: number): void {
    this.stopAudio();
    const { ctx, buffer } = this.o;
    this.clock.start(t, this.speed);
    if (t >= buffer.duration) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = this.speed;
    src.connect(this.gain);
    const now = ctx.currentTime;
    if (t >= 0) src.start(now, t);
    else src.start(now + -t / this.speed, 0);
    this.src = src;
  }

  private stopAudio(): void {
    if (!this.src) return;
    try {
      this.src.stop();
    } catch {
      /* not started */
    }
    this.src.disconnect();
    this.src = null;
  }

  private songTime(): number {
    return this.state === 'paused' || this.state === 'resuming' || this.state === 'finished' ? this.pausedAt : this.clock.now();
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
        this.playFrom(this.pausedAt);
        this.setState('playing');
      }
      return;
    }
    if (this.state !== 'countin' && this.state !== 'playing') return;

    if (this.state === 'countin') {
      this.setCountdown(countdownDigit(-t / this.speed));
      if (t >= 0) this.setState('playing');
    } else if (this.countdown !== null) {
      this.setCountdown(countdownDigit(-t / this.speed));
    }

    for (const j of this.session.advance(t)) this.feedback(j);

    const jump = loopJumpTarget(this.loop, t);
    if (jump !== null) {
      this.session.rearmFrom(jump);
      this.highway?.resetJudgements();
      this.playFrom(jump);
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
    if (judgement === 'perfect') sfx.play('perfect', 0.45);
    else if (judgement === 'good') sfx.play('hit', 0.45);
    else sfx.play('miss', 0.5);
    if (result.multiplierUp) sfx.play('combo', 0.6);
    if (judgement !== 'miss' && isComboMilestone(result.combo)) hw?.shake(result.combo >= 50 ? 0.6 : 0.35);
    this.o.callbacks.onJudgement(judgement, result.callouts);
  }

  /** Player strummed. `eventTimeStamp` = DOM event.timeStamp, used to back-date the input. */
  strum(eventTimeStamp?: number): void {
    if (this.state !== 'playing' && this.state !== 'countin') return;
    const raw = inputSongTime(this.clock.now(), performance.now(), eventTimeStamp, this.speed);
    const j = this.session.strum(applyLatency(raw, this.latencyMs, this.speed));
    if (j) this.feedback(j);
    else sfx.play('click', 0.25);
  }

  /** Spend a full Zero meter (Zero Mode = double points for a while). */
  activateZero(): void {
    if (this.state !== 'playing') return;
    if (this.session.keeper.activateZero()) {
      this.highway?.setOverdrive(true);
      sfx.play('combo');
      this.highway?.shake(0.5);
    }
  }

  pause(): void {
    if (this.state === 'paused' || this.state === 'finished') return;
    if (this.state !== 'resuming') this.pausedAt = Math.max(0, this.clock.now());
    this.clock.pause();
    this.stopAudio();
    this.setCountdown(null);
    this.setState('paused');
  }

  resume(): void {
    if (this.state !== 'paused') return;
    if (this.o.ctx.state === 'suspended') void this.o.ctx.resume().catch(() => undefined);
    this.resumeAt = performance.now() + COUNT_IN * 1000;
    this.setState('resuming');
  }

  private finish(): void {
    this.pausedAt = this.clock.now();
    this.stopAudio();
    this.setState('finished');
    for (const j of this.session.finish()) this.highway?.markJudged(j.index, j.judgement);
    this.o.callbacks.onFinish(this.session.summary(), this.practice);
  }

  // ---------- practice ----------

  private emitPractice(): void {
    this.o.callbacks.onPractice({ speed: this.speed, loop: { ...this.loop }, practice: this.practice });
  }

  setSpeed(r: number): void {
    const s = Math.min(1, Math.max(0.5, Math.round(r * 100) / 100));
    if (s === this.speed) return;
    if (s < 1) this.practice = true;
    const running = this.state === 'playing' || this.state === 'countin';
    const t = this.clock.now();
    this.speed = s;
    if (running) {
      // Restart the source at the heard position; SongClock re-anchors.
      this.playFrom(t);
    } else {
      this.clock.setRate(s);
    }
    this.emitPractice();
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
    this.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, v)), this.o.ctx.currentTime, 0.02);
  }

  setLatency(ms: number): void {
    this.latencyMs = ms;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.stopAudio();
    this.clock.pause();
    this.gain.disconnect();
    this.highway?.dispose();
  }
}
