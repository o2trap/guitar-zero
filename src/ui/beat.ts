/** Writes the `--beat` CSS variable (1 on the beat, decaying to 0). */

export function setBeatVar(pulse: number, el: HTMLElement = document.documentElement): void {
  el.style.setProperty('--beat', pulse.toFixed(3));
}

/** Pulse shape from a 0..1 beat phase. */
export function pulseFromPhase(phase: number): number {
  const p = phase - Math.floor(phase);
  return Math.exp(-p * 5);
}

/**
 * Drive a synthetic menu beat (no song playing). Returns a stop function.
 * Does nothing (and sets --beat to 0) when motion is reduced.
 */
export function startIdleBeat(bpm: number, reducedMotion: boolean): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (reducedMotion) {
    setBeatVar(0);
    return () => undefined;
  }
  const period = 60 / bpm;
  const t0 = performance.now();
  let raf = requestAnimationFrame(function tick(now) {
    setBeatVar(pulseFromPhase((now - t0) / 1000 / period));
    raf = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(raf);
}
