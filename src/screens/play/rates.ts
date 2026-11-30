/**
 * Practice-speed helpers. The Web Audio path can play at any rate (we use 5%
 * steps); YouTube only offers the rates `getAvailablePlaybackRates()` lists,
 * so requests are snapped to that list and the UI shows the real rate.
 */
import { stepSpeed } from './timing';

export const MIN_RATE = 0.5;
export const MAX_RATE = 1;
const EPS = 1e-6;

/** Rates from `available` inside [lo, hi], sorted ascending, de-duplicated. */
export function practiceRates(available: readonly number[], lo = MIN_RATE, hi = MAX_RATE): number[] {
  const out = available.filter((r) => Number.isFinite(r) && r >= lo - EPS && r <= hi + EPS).sort((a, b) => a - b);
  return out.filter((r, i) => i === 0 || Math.abs(r - out[i - 1]) > EPS);
}

/**
 * The available rate nearest to `requested` (clamped to [lo, hi]). Ties go to
 * the slower rate (safer for practice). With nothing usable, 1.
 */
export function snapRate(requested: number, available: readonly number[], lo = MIN_RATE, hi = MAX_RATE): number {
  const rates = practiceRates(available, lo, hi);
  if (rates.length === 0) return 1;
  const r = Math.min(hi, Math.max(lo, Number.isFinite(requested) ? requested : 1));
  let best = rates[0];
  for (const c of rates) {
    if (Math.abs(c - r) < Math.abs(best - r) - EPS) best = c;
  }
  return best;
}

/**
 * One step slower (-1) or faster (+1) from `current`. `rates` null = any rate
 * (5% steps); otherwise the next listed rate in that direction, or `current`
 * when there is none.
 */
export function stepRate(current: number, delta: -1 | 1, rates: readonly number[] | null): number {
  if (!rates) return stepSpeed(current, delta);
  const list = practiceRates(rates);
  if (delta > 0) return list.find((r) => r > current + EPS) ?? current;
  for (let i = list.length - 1; i >= 0; i--) if (list[i] < current - EPS) return list[i];
  return current;
}

/** "75%" — the rate actually playing. */
export function formatRate(r: number): string {
  return `${Math.round(r * 100)}%`;
}
