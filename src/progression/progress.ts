/**
 * The progress record (pure functions): migration from the stage-3 shape, applying a
 * run or an app event (XP, stats, streak, achievements), merging two records, and the
 * JSON backup format.
 *
 * Never-lose-data rules:
 * - `migrateProgress` accepts anything (v1 `{tutorialComplete, achievements}`, v2, junk)
 *   and keeps every valid value; invalid fields fall back to defaults one by one.
 * - Writers spread the raw stored object first, so fields from a newer version survive.
 * - Importing a backup MERGES (max XP / stats, union of achievements with the earliest
 *   date, union of clears) — it can only add progress, never remove it.
 */
import { DIFFICULTIES, type Difficulty } from '../types';
import { evaluateAchievements } from './achievements';
import { unlockedThemes } from './themes';
import {
  PROGRESS_EVENT_TYPES,
  PROGRESS_VERSION,
  type PlayerProgress,
  type PlayerStats,
  type ProgressEvent,
  type ProgressEventType,
  type RunRecord,
  type SongProgress,
} from './types';
import { isClear, levelForXp, runXp, type XpBreakdown } from './xp';

export const EMPTY_STATS: Readonly<PlayerStats> = {
  songsPlayed: 0,
  totalStrums: 0,
  perfects: 0,
  cleanChanges: 0,
  bestCombo: 0,
  sGrades: 0,
  timePlayedSec: 0,
  zeroActivations: 0,
  practiceRuns: 0,
  micRuns: 0,
};

const STAT_KEYS = Object.keys(EMPTY_STATS) as (keyof PlayerStats)[];

export function emptyProgress(now = Date.now()): PlayerProgress {
  return {
    version: PROGRESS_VERSION,
    tutorialComplete: false,
    achievements: [],
    unlockedAt: {},
    xp: 0,
    level: 1,
    stats: { ...EMPTY_STATS },
    songs: {},
    streak: { current: 0, best: 0, lastDay: null },
    dailyBonusDay: null,
    events: {},
    createdAt: now,
    updatedAt: now,
  };
}

// ---------- small validators ----------

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown): string | null => (typeof v === 'string' && DAY_RE.test(v) ? v : null);

function sanitizeSong(v: unknown): SongProgress | null {
  if (!isObj(v)) return null;
  const cleared = Array.isArray(v.cleared) ? DIFFICULTIES.filter((d) => (v.cleared as unknown[]).includes(d)) : [];
  return {
    title: typeof v.title === 'string' ? v.title.slice(0, 300) : '',
    plays: Math.floor(num(v.plays)),
    cleared,
    lastPlayed: num(v.lastPlayed),
  };
}

/**
 * Any stored/imported value → a valid v2 record. Stage-3 records
 * (`{tutorialComplete, achievements: string[]}`) keep their achievements (dated `now`,
 * the migration time, since the original date wasn't recorded).
 */
export function migrateProgress(raw: unknown, now = Date.now()): PlayerProgress {
  const p = emptyProgress(now);
  if (!isObj(raw)) return p;
  p.tutorialComplete = raw.tutorialComplete === true;
  p.xp = Math.floor(num(raw.xp));
  if (isObj(raw.stats)) for (const k of STAT_KEYS) p.stats[k] = num(raw.stats[k]);
  if (isObj(raw.songs)) {
    for (const [id, v] of Object.entries(raw.songs)) {
      const s = sanitizeSong(v);
      if (s) p.songs[id] = s;
    }
  }
  if (isObj(raw.streak)) {
    p.streak = { current: Math.floor(num(raw.streak.current)), best: Math.floor(num(raw.streak.best)), lastDay: day(raw.streak.lastDay) };
    p.streak.best = Math.max(p.streak.best, p.streak.current);
  }
  p.dailyBonusDay = day(raw.dailyBonusDay);
  if (isObj(raw.events)) {
    for (const t of PROGRESS_EVENT_TYPES) {
      const n = Math.floor(num(raw.events[t]));
      if (n > 0) p.events[t] = n;
    }
  }
  p.createdAt = num(raw.createdAt, now) || now;
  p.updatedAt = num(raw.updatedAt, now) || now;

  // Achievements: ordered id list (v1 + v2) and dates (v2).
  const dates = isObj(raw.unlockedAt) ? raw.unlockedAt : {};
  const ids = Array.isArray(raw.achievements) ? raw.achievements.filter((a): a is string => typeof a === 'string' && a.length > 0 && a.length < 100) : [];
  for (const id of Object.keys(dates)) if (!ids.includes(id) && num(dates[id], -1) >= 0) ids.push(id);
  for (const id of ids) {
    if (p.unlockedAt[id] !== undefined) continue;
    p.unlockedAt[id] = num(dates[id], -1) >= 0 ? num(dates[id]) : now;
    p.achievements.push(id);
  }
  // Stage 3 marked the tutorial without always awarding the achievement record: make them agree.
  if (p.tutorialComplete) {
    if (!p.events['tutorial-complete']) p.events['tutorial-complete'] = 1;
    if (p.unlockedAt['tutorial-complete'] === undefined) {
      p.unlockedAt['tutorial-complete'] = now;
      p.achievements.push('tutorial-complete');
    }
  } else if (p.unlockedAt['tutorial-complete'] !== undefined) {
    p.tutorialComplete = true;
  }
  p.level = levelForXp(p.xp);
  return p;
}

// ---------- days and streaks (local time) ----------

/** Local calendar day key, YYYY-MM-DD. */
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function previousDayKey(ts: number): string {
  const d = new Date(ts);
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12).getTime());
}

/** Streak after playing at `ts`. */
export function nextStreak(s: PlayerProgress['streak'], ts: number): PlayerProgress['streak'] {
  const today = dayKey(ts);
  if (s.lastDay === today) return { ...s, best: Math.max(s.best, s.current) };
  const current = s.lastDay === previousDayKey(ts) ? s.current + 1 : 1;
  return { current, best: Math.max(s.best, current), lastDay: today };
}

// ---------- applying runs and events ----------

export interface RunOutcome {
  xp: XpBreakdown;
  xpBefore: number;
  xpAfter: number;
  levelBefore: number;
  levelAfter: number;
  firstClear: boolean;
  /** Achievement ids earned by this run, in definition order. */
  newAchievements: string[];
  /** Theme ids unlocked by this run (level-ups or achievements). */
  newThemes: string[];
  streak: number;
}

function unlock(p: PlayerProgress, ids: string[], at: number): void {
  for (const id of ids) {
    if (p.unlockedAt[id] !== undefined) continue;
    p.unlockedAt[id] = at;
    p.achievements.push(id);
  }
}

function cloneProgress(p: PlayerProgress): PlayerProgress {
  return {
    ...p,
    achievements: [...p.achievements],
    unlockedAt: { ...p.unlockedAt },
    stats: { ...p.stats },
    songs: Object.fromEntries(Object.entries(p.songs).map(([k, v]) => [k, { ...v, cleared: [...v.cleared] }])),
    streak: { ...p.streak },
    events: { ...p.events },
  };
}

/** Apply one finished run. Pure: returns a new record and what changed. */
export function applyRun(prev: PlayerProgress, run: RunRecord): { progress: PlayerProgress; outcome: RunOutcome } {
  const p = cloneProgress(prev);
  const at = run.at;
  const s = run.summary;
  const practice = run.practice || !!run.tutorial;
  const themesBefore = unlockedThemes(prev);

  // First clear: not cleared before in progress, nor by a stored best score from before stage 5.
  const d: Difficulty = run.difficulty;
  const song: SongProgress | undefined = run.tutorial ? undefined : (p.songs[run.songId] ?? { title: run.songTitle, plays: 0, cleared: [], lastPlayed: 0 });
  const priorClear = (song?.cleared.includes(d) ?? false) || (run.priorBest?.[d] ? isClear(run.priorBest[d]?.accuracy ?? 0, false) : false);
  const clearNow = isClear(s.accuracy, practice);
  const firstClear = !!song && clearNow && !priorClear;

  const today = dayKey(at);
  const daily = p.dailyBonusDay !== today;
  const xp = runXp({ summary: s, difficulty: d, practice, firstClear, daily });

  // Stats.
  const st = p.stats;
  st.songsPlayed += 1;
  st.totalStrums += Math.max(0, (s.perfect ?? 0) + (s.good ?? 0));
  st.perfects += Math.max(0, s.perfect ?? 0);
  st.cleanChanges += Math.max(0, s.changes?.clean ?? 0);
  st.bestCombo = Math.max(st.bestCombo, s.maxCombo ?? 0);
  if (s.grade === 'S' && !practice) st.sGrades += 1;
  st.timePlayedSec += Math.max(0, Number.isFinite(run.playedSec) ? run.playedSec : 0);
  st.zeroActivations += Math.max(0, s.zeroActivations ?? 0);
  if (practice) st.practiceRuns += 1;
  if (run.input === 'mic') st.micRuns += 1;

  if (song) {
    song.title = run.songTitle || song.title;
    song.plays += 1;
    song.lastPlayed = at;
    if (clearNow && !song.cleared.includes(d)) song.cleared = DIFFICULTIES.filter((x) => x === d || song.cleared.includes(x));
    // Clears from best scores saved before stage 5 count towards "all three levels".
    for (const x of DIFFICULTIES) {
      const b = run.priorBest?.[x];
      if (b && isClear(b.accuracy, false) && !song.cleared.includes(x)) song.cleared = DIFFICULTIES.filter((y) => y === x || song.cleared.includes(y));
    }
    p.songs[run.songId] = song;
  }

  p.streak = nextStreak(p.streak, at);
  if (daily) p.dailyBonusDay = today;
  const xpBefore = p.xp;
  p.xp = xpBefore + xp.total;
  p.level = levelForXp(p.xp);

  const newAchievements = evaluateAchievements({ p, run });
  unlock(p, newAchievements, at);
  p.updatedAt = at;
  const themesAfter = unlockedThemes(p);

  return {
    progress: p,
    outcome: {
      xp,
      xpBefore,
      xpAfter: p.xp,
      levelBefore: levelForXp(xpBefore),
      levelAfter: p.level,
      firstClear,
      newAchievements,
      newThemes: themesAfter.filter((t) => !themesBefore.includes(t)),
      streak: p.streak.current,
    },
  };
}

/** Apply an app event (editor saved, YouTube song added…). */
export function applyEvent(prev: PlayerProgress, e: ProgressEvent, at = Date.now()): { progress: PlayerProgress; newAchievements: string[]; newThemes: string[] } {
  if (!PROGRESS_EVENT_TYPES.includes(e.type)) return { progress: prev, newAchievements: [], newThemes: [] };
  const p = cloneProgress(prev);
  const themesBefore = unlockedThemes(prev);
  p.events[e.type] = (p.events[e.type] ?? 0) + 1;
  if (e.type === 'tutorial-complete') p.tutorialComplete = true;
  const newAchievements = evaluateAchievements({ p });
  unlock(p, newAchievements, at);
  p.updatedAt = at;
  return { progress: p, newAchievements, newThemes: unlockedThemes(p).filter((t) => !themesBefore.includes(t)) };
}

/** Re-check event/stat rules without a run (e.g. after a migration or import). */
export function reevaluate(prev: PlayerProgress, at = Date.now()): { progress: PlayerProgress; newAchievements: string[] } {
  const ids = evaluateAchievements({ p: prev });
  if (!ids.length) return { progress: prev, newAchievements: [] };
  const p = cloneProgress(prev);
  unlock(p, ids, at);
  return { progress: p, newAchievements: ids };
}

// ---------- merging ----------

/** Combine two records without losing anything from either. */
export function mergeProgress(a: PlayerProgress, b: PlayerProgress): PlayerProgress {
  const p = cloneProgress(a);
  p.tutorialComplete = a.tutorialComplete || b.tutorialComplete;
  p.xp = Math.max(a.xp, b.xp);
  p.level = levelForXp(p.xp);
  for (const k of STAT_KEYS) p.stats[k] = Math.max(a.stats[k], b.stats[k]);
  for (const [id, s] of Object.entries(b.songs)) {
    const mine = p.songs[id];
    p.songs[id] = mine
      ? {
          title: mine.title || s.title,
          plays: Math.max(mine.plays, s.plays),
          cleared: DIFFICULTIES.filter((d) => mine.cleared.includes(d) || s.cleared.includes(d)),
          lastPlayed: Math.max(mine.lastPlayed, s.lastPlayed),
        }
      : { ...s, cleared: [...s.cleared] };
  }
  // Achievements: union, earliest date wins; order by date.
  for (const [id, t] of Object.entries(b.unlockedAt)) {
    p.unlockedAt[id] = p.unlockedAt[id] === undefined ? t : Math.min(p.unlockedAt[id], t);
  }
  p.achievements = [...new Set([...a.achievements, ...b.achievements, ...Object.keys(p.unlockedAt)])].sort((x, y) => (p.unlockedAt[x] ?? 0) - (p.unlockedAt[y] ?? 0));
  // Streak: the one with the later last day is current; best is the max.
  const later = (a.streak.lastDay ?? '') >= (b.streak.lastDay ?? '') ? a.streak : b.streak;
  p.streak = { current: later.current, best: Math.max(a.streak.best, b.streak.best), lastDay: later.lastDay };
  p.dailyBonusDay = (a.dailyBonusDay ?? '') >= (b.dailyBonusDay ?? '') ? a.dailyBonusDay : b.dailyBonusDay;
  for (const t of PROGRESS_EVENT_TYPES) {
    const n = Math.max(a.events[t] ?? 0, b.events[t] ?? 0);
    if (n > 0) p.events[t] = n;
  }
  p.createdAt = Math.min(a.createdAt, b.createdAt);
  p.updatedAt = Math.max(a.updatedAt, b.updatedAt);
  return p;
}

// ---------- backup file ----------

export const EXPORT_FORMAT = 'guitar-zero-progress';

export interface ProgressExport {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  progress: PlayerProgress;
}

export function exportProgress(p: PlayerProgress, now = Date.now()): string {
  const doc: ProgressExport = { format: EXPORT_FORMAT, version: PROGRESS_VERSION, exportedAt: new Date(now).toISOString(), progress: p };
  return JSON.stringify(doc, null, 2);
}

export class ProgressImportError extends Error {}

/**
 * Parse a backup file. Accepts our export document, or a bare progress record (v1 or v2).
 * Throws ProgressImportError with a player-facing message.
 */
export function parseProgressExport(text: string, now = Date.now()): PlayerProgress {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new ProgressImportError("That file isn't a Guitar Zero progress backup (not JSON).");
  }
  if (!isObj(doc)) throw new ProgressImportError("That file isn't a Guitar Zero progress backup.");
  let raw: unknown = doc;
  if (doc.format !== undefined) {
    if (doc.format !== EXPORT_FORMAT) throw new ProgressImportError("That file isn't a Guitar Zero progress backup.");
    if (typeof doc.version === 'number' && doc.version > PROGRESS_VERSION) {
      // A newer app wrote it: read what we understand (unknown fields are ignored, never fatal).
    }
    raw = doc.progress;
  } else if (!('achievements' in doc) && !('xp' in doc) && !('tutorialComplete' in doc)) {
    throw new ProgressImportError("That file isn't a Guitar Zero progress backup.");
  }
  if (!isObj(raw)) throw new ProgressImportError('The backup file has no progress in it.');
  return migrateProgress(raw, now);
}

/** Suggested backup file name. */
export function exportFileName(now = Date.now()): string {
  return `guitar-zero-progress-${dayKey(now)}.json`;
}

/** Favourite song: most plays (ties → most recently played). */
export function favouriteSong(p: PlayerProgress): { id: string; title: string; plays: number } | null {
  let best: { id: string; s: SongProgress } | null = null;
  for (const [id, s] of Object.entries(p.songs)) {
    if (s.plays <= 0) continue;
    if (!best || s.plays > best.s.plays || (s.plays === best.s.plays && s.lastPlayed > best.s.lastPlayed)) best = { id, s };
  }
  return best ? { id: best.id, title: best.s.title || 'Untitled', plays: best.s.plays } : null;
}

export type { ProgressEventType };
