/**
 * Progress persistence: the only progression code that touches IndexedDB. Every write is a
 * single read-modify-write transaction (`updateProgressRaw`) that starts from the stored raw
 * object, so unknown fields (a newer version's) are kept.
 */
import { loadProgressRaw, updateProgressRaw } from '../storage/db';
import { applyEvent, applyRun, mergeProgress, migrateProgress, reevaluate, type RunOutcome } from './progress';
import type { PlayerProgress, ProgressEvent, RunRecord } from './types';

type Listener = (p: PlayerProgress) => void;
const listeners = new Set<Listener>();
let cache: PlayerProgress | null = null;

/** Called with the new record after every successful write. */
export function onProgressChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function publish(p: PlayerProgress): void {
  cache = p;
  for (const fn of [...listeners]) {
    try {
      fn(p);
    } catch {
      /* a broken listener never blocks progress */
    }
  }
}

/** Last record loaded or written (null before the first load). */
export function cachedProgress(): PlayerProgress | null {
  return cache;
}

/** Write `next` merged over the raw stored object (keeps fields this version doesn't know). */
async function write(fn: (current: PlayerProgress) => PlayerProgress): Promise<PlayerProgress> {
  let out: PlayerProgress | null = null;
  await updateProgressRaw((raw) => {
    const next = fn(migrateProgress(raw));
    out = next;
    const base = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return { ...base, ...next };
  });
  publish(out!);
  return out!;
}

export async function loadPlayerProgress(): Promise<PlayerProgress> {
  try {
    const p = migrateProgress(await loadProgressRaw());
    cache = p;
    return p;
  } catch {
    return cache ?? migrateProgress(undefined);
  }
}

/** Apply a finished run. Resolves null if storage failed (the run still counts as played on screen). */
export async function recordRun(run: RunRecord): Promise<{ progress: PlayerProgress; outcome: RunOutcome } | null> {
  try {
    let outcome: RunOutcome | null = null;
    const progress = await write((cur) => {
      const r = applyRun(cur, run);
      outcome = r.outcome;
      return r.progress;
    });
    return { progress, outcome: outcome! };
  } catch (err) {
    console.warn('[progress] could not save the run', err);
    return null;
  }
}

/** Apply an app event. Resolves with the newly earned achievements / themes. */
export async function recordEvent(e: ProgressEvent): Promise<{ newAchievements: string[]; newThemes: string[] }> {
  try {
    let res = { newAchievements: [] as string[], newThemes: [] as string[] };
    await write((cur) => {
      const r = applyEvent(cur, e);
      res = { newAchievements: r.newAchievements, newThemes: r.newThemes };
      return r.progress;
    });
    return res;
  } catch (err) {
    console.warn('[progress] could not save event', e.type, err);
    return { newAchievements: [], newThemes: [] };
  }
}

/** Merge an imported backup into the stored progress (never removes anything). */
export async function importProgress(imported: PlayerProgress): Promise<PlayerProgress> {
  return write((cur) => reevaluate(mergeProgress(cur, imported)).progress);
}
