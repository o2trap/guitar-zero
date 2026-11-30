/**
 * Calibration helpers (pure). The metronome is scheduled on the shared
 * AudioContext; the player strums (mic) or taps (keys/touch/gamepad) on what
 * they HEAR. We compare against heard click times (scheduled + output latency),
 * so the measured offset is the input path only — the same quantity the play
 * engine corrects (see `src/screens/play/input.ts`).
 */

export const CAL_BPM = 90;
export const CAL_COUNT_IN = 4;
/**
 * 16 scored clicks (~11 s): `estimateLatency` needs ≥ 6 matches and ≥ half the
 * clicks, so 16 leaves room for a few missed strums (the mic module's author
 * asked for ≥ 16; the original brief said 8).
 */
export const CAL_BEATS = 16;
/** Settings.latencyOffsetMs is clamped to this (db.ts sanitizeSettings). */
export const MAX_OFFSET_MS = 200;

export interface ClickPlan {
  /** Count-in clicks ("listen"), context seconds. */
  countIn: number[];
  /** Clicks to strum on. */
  beats: number[];
  period: number;
}

export function clickPlan(start: number, bpm = CAL_BPM, countIn = CAL_COUNT_IN, beats = CAL_BEATS): ClickPlan {
  const period = 60 / bpm;
  const at = (i: number) => start + i * period;
  return {
    countIn: Array.from({ length: countIn }, (_, i) => at(i)),
    beats: Array.from({ length: beats }, (_, i) => at(countIn + i)),
    period,
  };
}

/**
 * Inputs that can belong to the scored beats: drops count-in strums and late
 * stragglers. Margins match `estimateLatency`'s offset range (−150…+500 ms),
 * a little wider before so an eager first strum still counts.
 */
export function inputsInWindow(inputs: number[], plan: Pick<ClickPlan, 'beats'>, before = 0.25, after = 0.55): number[] {
  if (!plan.beats.length) return [];
  const lo = plan.beats[0] - before;
  const hi = plan.beats[plan.beats.length - 1] + after;
  return inputs.filter((t) => t >= lo && t <= hi);
}

/** Per beat: signed error (ms) of the nearest input within half a period, or null (missed). */
export function beatHits(beats: number[], inputs: number[], period: number): (number | null)[] {
  return beats.map((b) => {
    let best: number | null = null;
    for (const t of inputs) {
      const d = t - b;
      if (Math.abs(d) <= period / 2 && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
    return best === null ? null : Math.round(best * 1000);
  });
}

/**
 * Turn a measured offset (ms, positive = inputs land AFTER the clicks) into
 * the Settings value, which is ADDED to input times: a late player needs a
 * negative offset.
 */
export function toLatencySetting(offsetMs: number): { latencyOffsetMs: number; clamped: boolean } {
  const v = -Math.round(offsetMs);
  const c = Math.min(MAX_OFFSET_MS, Math.max(-MAX_OFFSET_MS, v));
  return { latencyOffsetMs: c === 0 ? 0 : c, clamped: c !== v };
}

/** Short verdict for the result card. */
export function describeCalibration(r: { offsetMs: number; jitterMs: number; ok: boolean }): string {
  if (!r.ok) return "Couldn't lock on to your timing — try again, one strum per click.";
  if (r.jitterMs > 45) return 'Got it, but your strums were spread out. Another go may tighten it up.';
  if (Math.abs(r.offsetMs) > MAX_OFFSET_MS) return 'Very high delay: wired headphones help a lot (Bluetooth adds 150 ms+).';
  return 'Locked in. The game will line your strums up with the music.';
}
