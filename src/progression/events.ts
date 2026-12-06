/**
 * Progress event bus. Any screen can report a one-off action:
 *
 *   emitProgressEvent({ type: 'editor-saved' });
 *
 * The event is counted in the progress record and achievements are re-checked; anything
 * newly earned is announced to `onUnlock` subscribers (the app-wide unlock toast). Events
 * are processed one at a time, in order. Fire-and-forget: never throws, never blocks the UI.
 */
import { recordEvent } from './service';
import type { ProgressEvent } from './types';

export interface UnlockNotice {
  achievements: string[];
  themes: string[];
}

type UnlockListener = (n: UnlockNotice) => void;
const unlockListeners = new Set<UnlockListener>();
let chain: Promise<unknown> = Promise.resolve();

/** Subscribe to unlocks caused by events (and by runs, via `announceUnlocks`). */
export function onUnlock(fn: UnlockListener): () => void {
  unlockListeners.add(fn);
  return () => unlockListeners.delete(fn);
}

export function announceUnlocks(n: UnlockNotice): void {
  if (!n.achievements.length && !n.themes.length) return;
  for (const fn of [...unlockListeners]) {
    try {
      fn(n);
    } catch {
      /* ignore */
    }
  }
}

/** Report an app event. Resolves (never rejects) once it is stored and unlocks are announced. */
export function emitProgressEvent(e: ProgressEvent): Promise<UnlockNotice> {
  const p = chain.then(async () => {
    const r = await recordEvent(e);
    const notice = { achievements: r.newAchievements, themes: r.newThemes };
    announceUnlocks(notice);
    return notice;
  });
  chain = p.catch(() => undefined);
  return p.catch(() => ({ achievements: [], themes: [] }));
}
