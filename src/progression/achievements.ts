/**
 * Achievements: data-driven rules, evaluated after each run (with the run) and
 * after app events (without one). A rule sees the progress record AFTER the run
 * or event was applied. Unlocks are permanent; ids are stable (stored).
 */
import type { PlayerProgress, RunRecord } from './types';
import { isClear, levelForXp } from './xp';

export type AchievementCategory = 'songs' | 'skill' | 'zero' | 'explore' | 'dedication';

export interface AchievementContext {
  p: PlayerProgress;
  run?: RunRecord;
}

export interface AchievementDef {
  id: string;
  name: string;
  description: string;
  category: AchievementCategory;
  /** Hidden until earned: name and description show as "???". */
  hidden?: boolean;
  test: (c: AchievementContext) => boolean;
}

const run = (c: AchievementContext) => c.run;
const cleared = (r: RunRecord | undefined) => !!r && !r.tutorial && isClear(r.summary.accuracy, r.practice);
const ev = (c: AchievementContext, t: keyof PlayerProgress['events']) => (c.p.events[t] ?? 0) > 0;
const level = (c: AchievementContext) => levelForXp(c.p.xp);

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // --- songs ---
  { id: 'first-song', name: 'First Chord', description: 'Finish your first song.', category: 'songs', test: (c) => c.p.stats.songsPlayed >= 1 },
  { id: 'songs-10', name: 'Setlist', description: 'Finish 10 songs.', category: 'songs', test: (c) => c.p.stats.songsPlayed >= 10 },
  { id: 'songs-50', name: 'Road Warrior', description: 'Finish 50 songs.', category: 'songs', test: (c) => c.p.stats.songsPlayed >= 50 },
  { id: 'songs-100', name: 'Centurion', description: 'Finish 100 songs.', category: 'songs', test: (c) => c.p.stats.songsPlayed >= 100 },
  {
    id: 'triple-clear',
    name: 'Full Ladder',
    description: 'Clear Beginner, Advanced and Pro on the same song.',
    category: 'songs',
    test: (c) => Object.values(c.p.songs).some((s) => s.cleared.length >= 3),
  },
  // --- skill ---
  { id: 'first-s', name: 'Spotless', description: 'Get an S grade.', category: 'skill', test: (c) => c.p.stats.sGrades >= 1 },
  { id: 's-10', name: 'S-Tier Regular', description: 'Get 10 S grades.', category: 'skill', test: (c) => c.p.stats.sGrades >= 10 },
  { id: 'combo-100', name: 'Hundred Streak', description: 'Reach a 100 combo.', category: 'skill', test: (c) => c.p.stats.bestCombo >= 100 },
  { id: 'combo-500', name: 'Unbroken', description: 'Reach a 500 combo.', category: 'skill', hidden: true, test: (c) => c.p.stats.bestCombo >= 500 },
  {
    id: 'clean-10',
    name: 'Smooth Operator',
    description: '10 clean chord changes in a row.',
    category: 'skill',
    test: (c) => (run(c)?.summary.maxCleanStreak ?? 0) >= 10,
  },
  {
    id: 'clean-50',
    name: 'Shape Shifter',
    description: '50 clean chord changes in a row.',
    category: 'skill',
    hidden: true,
    test: (c) => (run(c)?.summary.maxCleanStreak ?? 0) >= 50,
  },
  { id: 'pro-clear', name: 'Pro Licence', description: 'Clear a song on Pro.', category: 'skill', test: (c) => cleared(run(c)) && run(c)?.difficulty === 'pro' },
  {
    id: 'flawless',
    name: 'Flawless',
    description: 'Every strum Perfect on a song with at least 20 strums.',
    category: 'skill',
    hidden: true,
    test: (c) => {
      const r = run(c);
      return !!r && !r.practice && r.summary.total >= 20 && r.summary.perfect === r.summary.total;
    },
  },
  {
    id: 'mic-s',
    name: 'Real Deal',
    description: 'Get an S grade in mic mode on Advanced or Pro.',
    category: 'skill',
    hidden: true,
    test: (c) => {
      const r = run(c);
      return !!r && r.input === 'mic' && !r.practice && r.difficulty !== 'beginner' && r.summary.grade === 'S';
    },
  },
  // --- Zero Mode ---
  { id: 'zero-first', name: 'Ground Zero', description: 'Trigger Zero Mode.', category: 'zero', test: (c) => (run(c)?.summary.zeroActivations ?? 0) >= 1 },
  {
    id: 'zero-5',
    name: 'Zero Gravity',
    description: 'Trigger Zero Mode 5 times in one song.',
    category: 'zero',
    test: (c) => (run(c)?.summary.zeroActivations ?? 0) >= 5,
  },
  {
    id: 'zero-10k',
    name: 'Double Down',
    description: 'Earn 10,000 bonus points from Zero Mode in one song.',
    category: 'zero',
    test: (c) => (run(c)?.summary.zeroBonus ?? 0) >= 10_000,
  },
  // --- explore ---
  { id: 'tutorial-complete', name: 'Tutorial Complete', description: 'Finish the tutorial.', category: 'explore', test: (c) => c.p.tutorialComplete || ev(c, 'tutorial-complete') },
  { id: 'calibrated', name: 'Dialled In', description: 'Calibrate your latency.', category: 'explore', test: (c) => ev(c, 'calibrated') },
  { id: 'mic-play', name: 'Plugged In', description: 'Finish a song in mic mode.', category: 'explore', test: (c) => c.p.stats.micRuns >= 1 },
  { id: 'song-added', name: 'Crate Digger', description: 'Add a song from an audio file.', category: 'explore', test: (c) => ev(c, 'song-added') },
  { id: 'youtube-added', name: 'Signal Found', description: 'Add a song from YouTube.', category: 'explore', test: (c) => ev(c, 'youtube-added') },
  { id: 'editor-saved', name: 'Fixer', description: 'Save chords in the chord editor.', category: 'explore', test: (c) => ev(c, 'editor-saved') },
  { id: 'sheet-pasted', name: 'Sheet Reader', description: 'Paste a chord sheet.', category: 'explore', test: (c) => ev(c, 'sheet-pasted') },
  {
    id: 'half-speed',
    name: 'Slow Burn',
    description: 'Finish a song at 50% speed.',
    category: 'explore',
    test: (c) => {
      const r = run(c);
      return !!r && r.minSpeed <= 0.5 + 1e-6;
    },
  },
  // --- dedication ---
  { id: 'streak-3', name: 'Habit Forming', description: 'Play on 3 days in a row.', category: 'dedication', test: (c) => c.p.streak.best >= 3 },
  { id: 'streak-7', name: 'Seven Nights', description: 'Play on 7 days in a row.', category: 'dedication', test: (c) => c.p.streak.best >= 7 },
  { id: 'hour-1', name: 'Hour of Power', description: 'Play for an hour in total.', category: 'dedication', test: (c) => c.p.stats.timePlayedSec >= 3600 },
  { id: 'level-10', name: 'Double Digits', description: 'Reach player level 10.', category: 'dedication', test: (c) => level(c) >= 10 },
  { id: 'level-25', name: 'Halfway There', description: 'Reach player level 25.', category: 'dedication', test: (c) => level(c) >= 25 },
  {
    id: 'night-owl',
    name: 'Night Owl',
    description: 'Finish a song between midnight and 4 am.',
    category: 'dedication',
    hidden: true,
    test: (c) => {
      const r = run(c);
      if (!r) return false;
      const h = new Date(r.at).getHours();
      return h >= 0 && h < 4;
    },
  },
];

export const ACHIEVEMENT_BY_ID: ReadonlyMap<string, AchievementDef> = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));

/** Ids whose rule passes now and that aren't unlocked yet (in definition order). */
export function evaluateAchievements(c: AchievementContext): string[] {
  const out: string[] = [];
  for (const a of ACHIEVEMENTS) {
    if (c.p.unlockedAt[a.id] !== undefined) continue;
    let ok = false;
    try {
      ok = a.test(c);
    } catch {
      ok = false;
    }
    if (ok) out.push(a.id);
  }
  return out;
}

/** Display name (unknown ids — e.g. from a newer version's backup — show their id). */
export function achievementName(id: string): string {
  return ACHIEVEMENT_BY_ID.get(id)?.name ?? id;
}
