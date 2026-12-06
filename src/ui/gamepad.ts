/**
 * Gamepad API polling. One shared rAF loop turns raw pad state into
 * edge-triggered intents (with auto-repeat for directions) and fans them out
 * to subscribers. The loop only runs while someone is subscribed.
 */
import type { Intent } from './menuNav';

/** Menu intents plus face/shoulder buttons screens can use for extra actions (chord editor, song select). */
export type PadIntent = Intent | 'start' | 'special' | 'alt' | 'lb' | 'rb' | 'lt' | 'rt' | 'any';

export interface PadSnapshot {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  confirm: boolean;
  back: boolean;
  start: boolean;
  /** Y / triangle (top face button). */
  special: boolean;
  /** X / square (left face button). */
  alt: boolean;
  /** Shoulder buttons / triggers. */
  lb: boolean;
  rb: boolean;
  lt: boolean;
  rt: boolean;
  /** Any button at all is pressed. */
  any: boolean;
}

export const EMPTY_PAD: PadSnapshot = {
  up: false,
  down: false,
  left: false,
  right: false,
  confirm: false,
  back: false,
  start: false,
  special: false,
  alt: false,
  lb: false,
  rb: false,
  lt: false,
  rt: false,
  any: false,
};

const AXIS = 0.5;

interface PadLike {
  buttons: ReadonlyArray<{ pressed: boolean; value?: number }>;
  axes: ReadonlyArray<number>;
}

/** Read a "standard mapping" gamepad into a snapshot. */
export function readPad(gp: PadLike): PadSnapshot {
  const b = (i: number) => !!gp.buttons[i]?.pressed;
  const ax = (i: number) => gp.axes[i] ?? 0;
  return {
    up: b(12) || ax(1) < -AXIS,
    down: b(13) || ax(1) > AXIS,
    left: b(14) || ax(0) < -AXIS,
    right: b(15) || ax(0) > AXIS,
    confirm: b(0),
    back: b(1),
    start: b(9),
    special: b(3),
    alt: b(2),
    lb: b(4),
    rb: b(5),
    lt: b(6),
    rt: b(7),
    any: gp.buttons.some((x) => x.pressed),
  };
}

export function mergePads(pads: PadSnapshot[]): PadSnapshot {
  const out = { ...EMPTY_PAD };
  for (const p of pads) for (const k of Object.keys(out) as (keyof PadSnapshot)[]) out[k] = out[k] || p[k];
  return out;
}

export const REPEAT_DELAY = 400;
export const REPEAT_RATE = 120;
const DIRS = ['up', 'down', 'left', 'right'] as const;

export interface RepeatState {
  /** Next time (ms) at which a held direction repeats. */
  next: Partial<Record<(typeof DIRS)[number], number>>;
}

/** Intents produced moving from `prev` to `cur` at time `now` (ms). Mutates `rep`. */
export function padEdges(prev: PadSnapshot, cur: PadSnapshot, now: number, rep: RepeatState): PadIntent[] {
  const out: PadIntent[] = [];
  for (const d of DIRS) {
    if (cur[d] && !prev[d]) {
      out.push(d);
      rep.next[d] = now + REPEAT_DELAY;
    } else if (cur[d] && prev[d]) {
      const n = rep.next[d] ?? now + REPEAT_DELAY;
      if (now >= n) {
        out.push(d);
        rep.next[d] = now + REPEAT_RATE;
      }
    } else if (!cur[d]) {
      delete rep.next[d];
    }
  }
  if (cur.confirm && !prev.confirm) out.push('confirm');
  if (cur.back && !prev.back) out.push('back');
  if (cur.start && !prev.start) out.push('start');
  if (cur.special && !prev.special) out.push('special');
  for (const k of ['alt', 'lb', 'rb', 'lt', 'rt'] as const) if (cur[k] && !prev[k]) out.push(k);
  if (cur.any && !prev.any) out.push('any');
  return out;
}

type Listener = (intent: PadIntent) => void;
const listeners = new Set<Listener>();
let prev: PadSnapshot = EMPTY_PAD;
const rep: RepeatState = { next: {} };
let raf = 0;

function poll(): void {
  raf = requestAnimationFrame(poll);
  const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
  const snaps: PadSnapshot[] = [];
  for (const p of pads) if (p && p.connected) snaps.push(readPad(p));
  const cur = mergePads(snaps);
  const intents = padEdges(prev, cur, performance.now(), rep);
  prev = cur;
  for (const i of intents) for (const l of [...listeners]) l(i);
}

/** Subscribe to gamepad intents. Returns an unsubscribe function. */
export function subscribePad(l: Listener): () => void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || !('getGamepads' in navigator)) {
    return () => undefined;
  }
  listeners.add(l);
  if (!raf) raf = requestAnimationFrame(poll);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}
