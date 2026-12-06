import { describe, expect, it } from 'vitest';
import type { ScoreSummary } from '../types';
import { ACHIEVEMENTS, ACHIEVEMENT_BY_ID, achievementName, evaluateAchievements, type AchievementContext } from './achievements';
import { emptyProgress } from './progress';
import type { PlayerProgress, RunRecord } from './types';
import { xpForLevel } from './xp';

const NOW = new Date(2026, 5, 15, 18, 30).getTime();

function summary(over: Partial<ScoreSummary> = {}): ScoreSummary {
  return {
    score: 10_000,
    maxCombo: 20,
    perfect: 30,
    good: 10,
    miss: 10,
    total: 50,
    strumAccuracy: 0.7,
    changes: { clean: 5, missed: 5, total: 10, accuracy: 0.5, chordChecked: false },
    accuracy: 0.62,
    grade: 'C',
    stars: 2,
    ...over,
  };
}

function run(over: Partial<RunRecord> = {}, s: Partial<ScoreSummary> = {}): RunRecord {
  return { songId: 'song', songTitle: 'Song', difficulty: 'advanced', summary: summary(s), practice: false, input: 'tap', minSpeed: 1, playedSec: 120, at: NOW, ...over };
}

function prog(fn: (p: PlayerProgress) => void = () => undefined): PlayerProgress {
  const p = emptyProgress(NOW);
  fn(p);
  return p;
}

const passes = (id: string, c: AchievementContext) => ACHIEVEMENT_BY_ID.get(id)!.test(c);

/** For every achievement: a context that earns it and one that doesn't. */
const CASES: Record<string, { yes: AchievementContext; no: AchievementContext }> = {
  'first-song': { yes: { p: prog((p) => (p.stats.songsPlayed = 1)) }, no: { p: prog() } },
  'songs-10': { yes: { p: prog((p) => (p.stats.songsPlayed = 10)) }, no: { p: prog((p) => (p.stats.songsPlayed = 9)) } },
  'songs-50': { yes: { p: prog((p) => (p.stats.songsPlayed = 50)) }, no: { p: prog((p) => (p.stats.songsPlayed = 49)) } },
  'songs-100': { yes: { p: prog((p) => (p.stats.songsPlayed = 100)) }, no: { p: prog((p) => (p.stats.songsPlayed = 99)) } },
  'triple-clear': {
    yes: { p: prog((p) => (p.songs.a = { title: 'A', plays: 3, cleared: ['beginner', 'advanced', 'pro'], lastPlayed: 1 })) },
    no: { p: prog((p) => (p.songs.a = { title: 'A', plays: 3, cleared: ['beginner', 'pro'], lastPlayed: 1 })) },
  },
  'first-s': { yes: { p: prog((p) => (p.stats.sGrades = 1)) }, no: { p: prog() } },
  's-10': { yes: { p: prog((p) => (p.stats.sGrades = 10)) }, no: { p: prog((p) => (p.stats.sGrades = 9)) } },
  'combo-100': { yes: { p: prog((p) => (p.stats.bestCombo = 100)) }, no: { p: prog((p) => (p.stats.bestCombo = 99)) } },
  'combo-500': { yes: { p: prog((p) => (p.stats.bestCombo = 500)) }, no: { p: prog((p) => (p.stats.bestCombo = 499)) } },
  'clean-10': { yes: { p: prog(), run: run({}, { maxCleanStreak: 10 }) }, no: { p: prog(), run: run({}, { maxCleanStreak: 9 }) } },
  'clean-50': { yes: { p: prog(), run: run({}, { maxCleanStreak: 50 }) }, no: { p: prog(), run: run({}, { maxCleanStreak: 49 }) } },
  'pro-clear': {
    yes: { p: prog(), run: run({ difficulty: 'pro' }, { accuracy: 0.5 }) },
    no: { p: prog(), run: run({ difficulty: 'pro', practice: true }, { accuracy: 0.9 }) },
  },
  flawless: {
    yes: { p: prog(), run: run({}, { perfect: 20, good: 0, miss: 0, total: 20 }) },
    no: { p: prog(), run: run({}, { perfect: 19, good: 0, miss: 0, total: 19 }) },
  },
  'mic-s': {
    yes: { p: prog(), run: run({ input: 'mic', difficulty: 'pro' }, { grade: 'S' }) },
    no: { p: prog(), run: run({ input: 'mic', difficulty: 'beginner' }, { grade: 'S' }) },
  },
  'zero-first': { yes: { p: prog(), run: run({}, { zeroActivations: 1 }) }, no: { p: prog(), run: run({}, { zeroActivations: 0 }) } },
  'zero-5': { yes: { p: prog(), run: run({}, { zeroActivations: 5 }) }, no: { p: prog(), run: run({}, { zeroActivations: 4 }) } },
  'zero-10k': { yes: { p: prog(), run: run({}, { zeroBonus: 10_000 }) }, no: { p: prog(), run: run({}, { zeroBonus: 9_999 }) } },
  'tutorial-complete': { yes: { p: prog((p) => (p.tutorialComplete = true)) }, no: { p: prog() } },
  calibrated: { yes: { p: prog((p) => (p.events.calibrated = 1)) }, no: { p: prog((p) => (p.events['editor-saved'] = 1)) } },
  'mic-play': { yes: { p: prog((p) => (p.stats.micRuns = 1)) }, no: { p: prog((p) => (p.stats.songsPlayed = 5)) } },
  'song-added': { yes: { p: prog((p) => (p.events['song-added'] = 1)) }, no: { p: prog() } },
  'youtube-added': { yes: { p: prog((p) => (p.events['youtube-added'] = 2)) }, no: { p: prog((p) => (p.events['song-added'] = 1)) } },
  'editor-saved': { yes: { p: prog((p) => (p.events['editor-saved'] = 1)) }, no: { p: prog() } },
  'sheet-pasted': { yes: { p: prog((p) => (p.events['sheet-pasted'] = 1)) }, no: { p: prog((p) => (p.events['editor-saved'] = 1)) } },
  'half-speed': { yes: { p: prog(), run: run({ minSpeed: 0.5, practice: true }) }, no: { p: prog(), run: run({ minSpeed: 0.55, practice: true }) } },
  'streak-3': { yes: { p: prog((p) => (p.streak = { current: 1, best: 3, lastDay: null })) }, no: { p: prog((p) => (p.streak = { current: 2, best: 2, lastDay: null })) } },
  'streak-7': { yes: { p: prog((p) => (p.streak = { current: 7, best: 7, lastDay: null })) }, no: { p: prog((p) => (p.streak = { current: 6, best: 6, lastDay: null })) } },
  'hour-1': { yes: { p: prog((p) => (p.stats.timePlayedSec = 3600)) }, no: { p: prog((p) => (p.stats.timePlayedSec = 3599)) } },
  'level-10': { yes: { p: prog((p) => (p.xp = xpForLevel(10))) }, no: { p: prog((p) => (p.xp = xpForLevel(10) - 1)) } },
  'level-25': { yes: { p: prog((p) => (p.xp = xpForLevel(25))) }, no: { p: prog((p) => (p.xp = xpForLevel(24))) } },
  'night-owl': {
    yes: { p: prog(), run: run({ at: new Date(2026, 5, 15, 2, 10).getTime() }) },
    no: { p: prog(), run: run({ at: new Date(2026, 5, 15, 4, 0).getTime() }) },
  },
};

describe('achievement definitions', () => {
  it('has about 30, unique ids, names and descriptions, some hidden', () => {
    expect(ACHIEVEMENTS.length).toBeGreaterThanOrEqual(25);
    expect(new Set(ACHIEVEMENTS.map((a) => a.id)).size).toBe(ACHIEVEMENTS.length);
    expect(new Set(ACHIEVEMENTS.map((a) => a.name)).size).toBe(ACHIEVEMENTS.length);
    for (const a of ACHIEVEMENTS) expect(a.description.length).toBeGreaterThan(5);
    expect(ACHIEVEMENTS.filter((a) => a.hidden).length).toBeGreaterThanOrEqual(3);
  });

  it('keeps the stage-3 id for the tutorial', () => {
    expect(ACHIEVEMENT_BY_ID.has('tutorial-complete')).toBe(true);
    expect(achievementName('tutorial-complete')).toBe('Tutorial Complete');
    expect(achievementName('from-the-future')).toBe('from-the-future');
  });

  it('every rule has a test case below', () => {
    expect(Object.keys(CASES).sort()).toEqual(ACHIEVEMENTS.map((a) => a.id).sort());
  });
});

describe('achievement rules', () => {
  for (const [id, c] of Object.entries(CASES)) {
    it(id, () => {
      expect(passes(id, c.yes)).toBe(true);
      expect(passes(id, c.no)).toBe(false);
    });
  }

  it('run-only rules never fire without a run', () => {
    for (const id of ['clean-10', 'pro-clear', 'flawless', 'zero-first', 'half-speed', 'night-owl', 'mic-s']) {
      expect(passes(id, { p: prog() })).toBe(false);
    }
  });

  it('tutorial runs never count as a Pro clear', () => {
    expect(passes('pro-clear', { p: prog(), run: run({ difficulty: 'pro', tutorial: true }, { accuracy: 1 }) })).toBe(false);
  });
});

describe('evaluateAchievements', () => {
  it('returns only new ids, in definition order', () => {
    const p = prog((x) => {
      x.stats.songsPlayed = 10;
      x.unlockedAt['first-song'] = 1;
    });
    expect(evaluateAchievements({ p })).toEqual(['songs-10']);
    const withRun = evaluateAchievements({ p, run: run({}, { zeroActivations: 5, maxCleanStreak: 12 }) });
    expect(withRun).toEqual(['songs-10', 'clean-10', 'zero-first', 'zero-5']);
  });
});
