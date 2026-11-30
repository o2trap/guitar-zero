/**
 * The ONLY place the UI touches `src/mic/**` (stage 3 DSP). If a signature
 * there changes, fix it here. Screens call `micDeps()` so tests (and a future
 * dev mock) can stand in for the real microphone.
 *
 * API used (CONTRACTS.md, stage 3, plus the real module's extra options):
 *   startMic(opts?: { deviceId?, ctx?, difficulty? }): Promise<MicInput>
 *     — we pass the game's shared AudioContext (`getAudioContext()`), so mic
 *       times are on the Web Audio transport's clock (exact mapping, input.ts).
 *   MicInput { ctx, level(), onStrum(cb) → unsub, setExpectedChordProvider(fn), stop() }
 *   Strum { ctxTime, strength, chord, chordOk?, confidence }
 *   MicError { code: 'denied' | 'no-device' | 'insecure' | 'unsupported' | 'failed' }
 *   estimateLatency(clickTimes, onsetTimes) → { offsetMs, jitterMs, matched, ok }
 *     offsetMs > 0 = onsets come AFTER the clicks.
 */
import { getAudioContext } from '../../audio/sfx';
import { estimateLatency } from '../../mic/calibration';
import { startMic, type MicInput, type StartMicOptions } from '../../mic/micInput';
import type { Difficulty } from '../../types';
import type { MicLike } from './input';

export { micErrorCode, micErrorHelp, type MicErrorCode } from './micHelp';

/** What the screens use: the contract's MicInput, as seen through `input.ts`'s MicLike. */
export interface MicHandle extends MicLike {
  readonly ctx: AudioContext;
  stop(): void;
}

export interface LatencyEstimate {
  offsetMs: number;
  jitterMs: number;
  matched: number;
  ok: boolean;
}

export interface MicStartOptions {
  deviceId?: string;
  /** Chord-match strictness preset (defaults to the mic module's own). */
  difficulty?: Difficulty;
}

export interface MicDeps {
  startMic(opts: MicStartOptions): Promise<MicHandle>;
  estimateLatency(clickTimes: number[], onsetTimes: number[]): LatencyEstimate;
}

/** Resume a suspended mic context now and on the next gesture (iOS starts contexts suspended outside a gesture). */
function keepRunning(ctx: AudioContext): void {
  if (ctx.state !== 'suspended' || typeof window === 'undefined') return;
  void ctx.resume().catch(() => undefined);
  const events = ['pointerdown', 'keydown', 'touchend'] as const;
  const h = () => {
    void ctx.resume().catch(() => undefined);
    events.forEach((e) => window.removeEventListener(e, h, true));
  };
  events.forEach((e) => window.addEventListener(e, h, true));
}

const real: MicDeps = {
  async startMic(opts) {
    if (typeof window !== 'undefined' && window.isSecureContext === false) throw Object.assign(new Error('insecure'), { code: 'insecure' });
    const o: StartMicOptions = { deviceId: opts.deviceId, difficulty: opts.difficulty, ctx: getAudioContext() ?? undefined };
    const m: MicInput = await startMic(o);
    keepRunning(m.ctx);
    return m as unknown as MicHandle;
  },
  estimateLatency: (c, o) => estimateLatency(c, o),
};

let deps: MicDeps = real;

export function micDeps(): MicDeps {
  return deps;
}

/** Tests / dev only: swap in fakes. */
export function setMicDeps(over: Partial<MicDeps> | null): void {
  deps = over ? { ...real, ...over } : real;
}

/** Karplus-Strong guitar from `src/mic/guitarSynth` (used for the tutorial song's guide guitar). */
export { renderStrums as renderGuitarStrums } from '../../mic/guitarSynth';
