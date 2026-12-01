/**
 * XP and player levels (pure, no storage).
 *
 * XP for one finished run:
 *   score     = round(0.6 · √score)                     (a 10 000-point run → 60, 100 000 → 190)
 *   accuracy  = round(120 · accuracy²)                  (0..120, rewards clean play far more than OK play)
 *   changes   = 2 per clean chord change, max 120
 *   combo     = round(0.4 · max combo), max 100
 *   grade     = S +60 · A +30 · B +10 · C 0
 *   subtotal  = (score + accuracy + changes + combo + grade) × level multiplier
 *               (beginner ×1, advanced ×1.35, pro ×1.75)
 *   practice  = subtotal × 0.4 when the run used a slower speed or a loop (or was the tutorial song);
 *               practice runs never earn the first-clear bonus
 *   first clear  +150 × level multiplier the first time a song is cleared on that level
 *                (cleared = not practice and overall accuracy ≥ 50 %)
 *   daily bonus  +100 for the first run of the day (local time)
 *   Every finished run earns at least 5 XP.
 *
 * Level curve (1 … 50): total XP needed to REACH level L is
 *   xpForLevel(L) = round(60 · (L−1)^1.8 + 140 · (L−1))
 * → level 2 at 200 XP, 5 at 1 288, 10 at 4 392, 25 at 21 663, 50 at 73 006.
 * Each level costs a bit more than the one before (strictly increasing steps).
 */
import type { Difficulty, Grade, ScoreSummary } from '../types';

export const MAX_LEVEL = 50;
/** Overall accuracy a run needs (outside practice) to count as "cleared". */
export const CLEAR_ACCURACY = 0.5;
export const LEVEL_MULTIPLIER: Readonly<Record<Difficulty, number>> = { beginner: 1, advanced: 1.35, pro: 1.75 };
export const PRACTICE_FACTOR = 0.4;
export const GRADE_XP: Readonly<Record<Grade, number>> = { S: 60, A: 30, B: 10, C: 0 };
export const FIRST_CLEAR_XP = 150;
export const DAILY_BONUS_XP = 100;
export const MIN_RUN_XP = 5;

export interface XpInput {
  summary: Pick<ScoreSummary, 'score' | 'accuracy' | 'maxCombo' | 'grade'> & { changes?: { clean: number } };
  difficulty: Difficulty;
  /** Slower speed / loop / tutorial song: reduced XP, no first-clear bonus. */
  practice: boolean;
  /** First time this song is cleared on this level (ignored for practice runs). */
  firstClear: boolean;
  /** First run of the (local) day. */
  daily: boolean;
}

export type XpPart = 'score' | 'accuracy' | 'changes' | 'combo' | 'grade' | 'level' | 'practice' | 'firstClear' | 'daily' | 'minimum';

export interface XpLine {
  key: XpPart;
  label: string;
  xp: number;
}

export interface XpBreakdown {
  lines: XpLine[];
  total: number;
}

const finite = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** True when a run counts as a clear (practice runs never do). */
export function isClear(accuracy: number, practice: boolean): boolean {
  return !practice && finite(accuracy) >= CLEAR_ACCURACY;
}

/** XP for one run, line by line (lines with 0 XP are left out). */
export function runXp(input: XpInput): XpBreakdown {
  const s = input.summary;
  const acc = Math.min(1, Math.max(0, finite(s.accuracy)));
  const mult = LEVEL_MULTIPLIER[input.difficulty] ?? 1;
  const base: XpLine[] = [
    { key: 'score', label: 'Score', xp: Math.round(0.6 * Math.sqrt(Math.max(0, finite(s.score)))) },
    { key: 'accuracy', label: 'Accuracy', xp: Math.round(120 * acc * acc) },
    { key: 'changes', label: 'Clean changes', xp: Math.min(120, 2 * Math.max(0, Math.floor(finite(s.changes?.clean)))) },
    { key: 'combo', label: 'Max combo', xp: Math.min(100, Math.round(0.4 * Math.max(0, finite(s.maxCombo)))) },
    { key: 'grade', label: `Grade ${s.grade}`, xp: GRADE_XP[s.grade] ?? 0 },
  ];
  const lines = base.filter((l) => l.xp > 0);
  const raw = base.reduce((n, l) => n + l.xp, 0);
  let subtotal = Math.round(raw * mult);
  if (subtotal !== raw) lines.push({ key: 'level', label: `Level ×${mult}`, xp: subtotal - raw });
  if (input.practice) {
    const reduced = Math.round(subtotal * PRACTICE_FACTOR);
    if (reduced !== subtotal) lines.push({ key: 'practice', label: `Practice ×${PRACTICE_FACTOR}`, xp: reduced - subtotal });
    subtotal = reduced;
  }
  let total = subtotal;
  if (input.firstClear && !input.practice) {
    const b = Math.round(FIRST_CLEAR_XP * mult);
    lines.push({ key: 'firstClear', label: 'First clear', xp: b });
    total += b;
  }
  if (input.daily) {
    lines.push({ key: 'daily', label: 'First play today', xp: DAILY_BONUS_XP });
    total += DAILY_BONUS_XP;
  }
  if (total < MIN_RUN_XP) {
    lines.push({ key: 'minimum', label: 'Finished a song', xp: MIN_RUN_XP - total });
    total = MIN_RUN_XP;
  }
  return { lines, total };
}

/** Total XP needed to reach level `level` (1 → 0). Levels above MAX_LEVEL are clamped. */
export function xpForLevel(level: number): number {
  const l = Math.min(MAX_LEVEL, Math.max(1, Math.floor(finite(level, 1))));
  const n = l - 1;
  return Math.round(60 * Math.pow(n, 1.8) + 140 * n);
}

/** Player level for a total XP (1 … MAX_LEVEL). */
export function levelForXp(xp: number): number {
  const x = Math.max(0, finite(xp));
  let lo = 1;
  let hi = MAX_LEVEL;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (xpForLevel(mid) <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface LevelProgress {
  level: number;
  /** XP earned inside the current level. */
  into: number;
  /** XP the current level spans (0 at max level). */
  span: number;
  /** 0..1 towards the next level (1 at max level). */
  fraction: number;
  /** XP still needed for the next level (0 at max level). */
  toNext: number;
  max: boolean;
}

export function levelProgress(xp: number): LevelProgress {
  const x = Math.max(0, finite(xp));
  const level = levelForXp(x);
  if (level >= MAX_LEVEL) return { level, into: x - xpForLevel(MAX_LEVEL), span: 0, fraction: 1, toNext: 0, max: true };
  const lo = xpForLevel(level);
  const hi = xpForLevel(level + 1);
  return { level, into: x - lo, span: hi - lo, fraction: (x - lo) / (hi - lo), toNext: hi - x, max: false };
}

/** Title bands (original names). `from` = first level of the band. */
export const TITLES: ReadonlyArray<{ from: number; title: string }> = [
  { from: 1, title: 'Open Strings' },
  { from: 5, title: 'Chord Chaser' },
  { from: 10, title: 'Strum Cadet' },
  { from: 15, title: 'Barre Raider' },
  { from: 20, title: 'Groove Engineer' },
  { from: 25, title: 'Riff Runner' },
  { from: 30, title: 'Neon Picker' },
  { from: 35, title: 'Fretboard Phantom' },
  { from: 40, title: 'Rhythm Machine' },
  { from: 45, title: 'Highway Legend' },
  { from: 50, title: 'Absolute Zero' },
];

export function titleForLevel(level: number): string {
  let t = TITLES[0].title;
  for (const b of TITLES) if (level >= b.from) t = b.title;
  return t;
}
