import { describe, expect, it } from 'vitest';
import type { ScoreSummary } from '../types';
import {
  ProgressImportError,
  applyEvent,
  applyRun,
  dayKey,
  emptyProgress,
  exportFileName,
  exportProgress,
  favouriteSong,
  mergeProgress,
  migrateProgress,
  nextStreak,
  parseProgressExport,
  reevaluate,
} from './progress';
import { THEMES, effectiveTheme, isThemeUnlocked, unlockText, unlockedThemes } from './themes';
import type { PlayerProgress, RunRecord } from './types';
import { DAILY_BONUS_XP, levelForXp, xpForLevel } from './xp';
import { HIGHWAY_PALETTES, contrast } from '../game/highwayThemes';

const day = (d: number, h = 18) => new Date(2026, 5, d, h, 0).getTime();

function summary(over: Partial<ScoreSummary> = {}): ScoreSummary {
  return {
    score: 20_000,
    maxCombo: 40,
    perfect: 40,
    good: 5,
    miss: 5,
    total: 50,
    strumAccuracy: 0.85,
    changes: { clean: 12, missed: 3, total: 15, accuracy: 0.8, chordChecked: false },
    accuracy: 0.83,
    grade: 'B',
    stars: 3,
    ...over,
  };
}

function run(over: Partial<RunRecord> = {}, s: Partial<ScoreSummary> = {}): RunRecord {
  return { songId: 's1', songTitle: 'Song One', difficulty: 'beginner', summary: summary(s), practice: false, input: 'tap', minSpeed: 1, playedSec: 150, at: day(10), ...over };
}

describe('migrateProgress', () => {
  it('turns junk into an empty record', () => {
    for (const raw of [undefined, null, 42, 'x', [1, 2]]) {
      const p = migrateProgress(raw, 1000);
      expect(p).toEqual(emptyProgress(1000));
    }
  });

  it('upgrades the stage-3 record, keeping the tutorial achievement', () => {
    const p = migrateProgress({ tutorialComplete: true, achievements: ['tutorial-complete'] }, 5000);
    expect(p.version).toBe(2);
    expect(p.tutorialComplete).toBe(true);
    expect(p.achievements).toEqual(['tutorial-complete']);
    expect(p.unlockedAt).toEqual({ 'tutorial-complete': 5000 });
    expect(p.events['tutorial-complete']).toBe(1);
    expect(p.xp).toBe(0);
    expect(p.level).toBe(1);
  });

  it('stage-3: tutorial done without the achievement id gets it; unknown achievement ids are kept', () => {
    const p = migrateProgress({ tutorialComplete: true, achievements: ['legacy-thing'] }, 7);
    expect(p.achievements).toEqual(['legacy-thing', 'tutorial-complete']);
    const q = migrateProgress({ tutorialComplete: false, achievements: ['tutorial-complete'] }, 7);
    expect(q.tutorialComplete).toBe(true);
  });

  it('keeps every valid v2 field and drops only invalid ones', () => {
    const good = applyRun(emptyProgress(1), run()).progress;
    const raw = JSON.parse(JSON.stringify(good));
    expect(migrateProgress(raw, 99)).toEqual(good);
    raw.xp = -5;
    raw.stats.bestCombo = 'lots';
    raw.songs.bad = 'nope';
    raw.songs.s1.cleared = ['pro', 'expert', 'beginner'];
    raw.streak.lastDay = 'yesterday';
    raw.unlockedAt.weird = 'x';
    const p = migrateProgress(raw, 99);
    expect(p.xp).toBe(0);
    expect(p.stats.bestCombo).toBe(0);
    expect(p.stats.songsPlayed).toBe(1);
    expect(p.songs.bad).toBeUndefined();
    expect(p.songs.s1.cleared).toEqual(['beginner', 'pro']);
    expect(p.streak.lastDay).toBeNull();
    expect(p.achievements).toEqual(good.achievements);
  });

  it('recomputes the level from XP', () => {
    expect(migrateProgress({ xp: xpForLevel(12) + 3, level: 1 }).level).toBe(12);
  });
});

describe('streaks', () => {
  it('counts consecutive local days, same day keeps it, a gap resets', () => {
    let s = { current: 0, best: 0, lastDay: null as string | null };
    s = nextStreak(s, day(1));
    expect(s).toEqual({ current: 1, best: 1, lastDay: dayKey(day(1)) });
    s = nextStreak(s, day(1, 23));
    expect(s.current).toBe(1);
    s = nextStreak(s, day(2, 0));
    s = nextStreak(s, day(3, 9));
    expect(s.current).toBe(3);
    s = nextStreak(s, day(5));
    expect(s).toMatchObject({ current: 1, best: 3 });
  });

  it('works across a month boundary', () => {
    const a = new Date(2026, 0, 31, 20).getTime();
    const b = new Date(2026, 1, 1, 8).getTime();
    expect(nextStreak(nextStreak({ current: 0, best: 0, lastDay: null }, a), b).current).toBe(2);
  });
});

describe('applyRun', () => {
  it('adds XP, stats, song progress, daily bonus, first clear and first achievements', () => {
    const { progress: p, outcome: o } = applyRun(emptyProgress(1), run());
    expect(o.xpBefore).toBe(0);
    expect(o.xpAfter).toBe(o.xp.total);
    expect(p.xp).toBe(o.xp.total);
    expect(o.firstClear).toBe(true);
    expect(o.xp.lines.map((l) => l.key)).toEqual(expect.arrayContaining(['firstClear', 'daily']));
    expect(p.stats).toMatchObject({ songsPlayed: 1, totalStrums: 45, perfects: 40, cleanChanges: 12, bestCombo: 40, timePlayedSec: 150 });
    expect(p.songs.s1).toEqual({ title: 'Song One', plays: 1, cleared: ['beginner'], lastPlayed: day(10) });
    expect(o.newAchievements).toContain('first-song');
    expect(p.unlockedAt['first-song']).toBe(day(10));
    expect(p.streak.current).toBe(1);
    expect(o.levelAfter).toBe(levelForXp(p.xp));
    expect(o.levelAfter).toBeGreaterThan(o.levelBefore);
  });

  it('second run the same day: no daily bonus, no repeated first clear, no repeated achievements', () => {
    const first = applyRun(emptyProgress(1), run()).progress;
    const { progress: p, outcome: o } = applyRun(first, run({ at: day(10, 20) }));
    expect(o.firstClear).toBe(false);
    expect(o.xp.lines.some((l) => l.key === 'daily' || l.key === 'firstClear')).toBe(false);
    expect(o.newAchievements).not.toContain('first-song');
    expect(p.songs.s1.plays).toBe(2);
    // Next day: the daily bonus is back.
    const next = applyRun(p, run({ at: day(11) }));
    expect(next.outcome.xp.lines.find((l) => l.key === 'daily')?.xp).toBe(DAILY_BONUS_XP);
    expect(next.progress.streak.current).toBe(2);
  });

  it('no first clear when an older best score already cleared that level', () => {
    const { outcome } = applyRun(emptyProgress(1), run({ priorBest: { beginner: { accuracy: 0.7 } } }));
    expect(outcome.firstClear).toBe(false);
  });

  it('old best scores count towards clearing all three levels', () => {
    const { progress, outcome } = applyRun(emptyProgress(1), run({ difficulty: 'pro', priorBest: { beginner: { accuracy: 0.9 }, advanced: { accuracy: 0.6 } } }));
    expect(progress.songs.s1.cleared).toEqual(['beginner', 'advanced', 'pro']);
    expect(outcome.newAchievements).toEqual(expect.arrayContaining(['triple-clear', 'pro-clear']));
  });

  it('practice runs: reduced XP, no clear, no S grade count, counted as practice; 50 % speed achievement', () => {
    const { progress: p, outcome: o } = applyRun(emptyProgress(1), run({ practice: true, minSpeed: 0.5 }, { grade: 'S', accuracy: 0.97 }));
    expect(o.firstClear).toBe(false);
    expect(p.songs.s1.cleared).toEqual([]);
    expect(p.stats.sGrades).toBe(0);
    expect(p.stats.practiceRuns).toBe(1);
    expect(o.xp.lines.some((l) => l.key === 'practice')).toBe(true);
    expect(o.newAchievements).toContain('half-speed');
    expect(o.newAchievements).not.toContain('first-s');
  });

  it('tutorial runs count as played practice but leave no song entry', () => {
    const { progress: p } = applyRun(emptyProgress(1), run({ tutorial: true, songId: 'demo' }));
    expect(p.songs.demo).toBeUndefined();
    expect(p.stats.songsPlayed).toBe(1);
    expect(p.stats.practiceRuns).toBe(1);
  });

  it('S grade unlocks Solar Flare; mic run counts; Zero stats add up', () => {
    const { progress: p, outcome: o } = applyRun(emptyProgress(1), run({ input: 'mic' }, { grade: 'S', accuracy: 0.97, zeroActivations: 2, zeroBonus: 1200 }));
    expect(o.newAchievements).toEqual(expect.arrayContaining(['first-s', 'mic-play', 'zero-first']));
    expect(o.newThemes).toContain('solar');
    expect(p.stats).toMatchObject({ sGrades: 1, micRuns: 1, zeroActivations: 2 });
  });

  it('level-ups unlock level themes and report them once', () => {
    const near = { ...emptyProgress(1), xp: xpForLevel(3) - 10 };
    const r = applyRun(near, run());
    expect(r.outcome.levelAfter).toBeGreaterThanOrEqual(3);
    expect(r.outcome.newThemes).toContain('midnight');
    const again = applyRun(r.progress, run({ at: day(10, 21) }));
    expect(again.outcome.newThemes).not.toContain('midnight');
  });

  it('does not mutate its input', () => {
    const base = emptyProgress(1);
    const snapshot = JSON.stringify(base);
    applyRun(base, run());
    expect(JSON.stringify(base)).toBe(snapshot);
  });
});

describe('applyEvent', () => {
  it('counts events and unlocks their achievements once', () => {
    const a = applyEvent(emptyProgress(1), { type: 'editor-saved' }, 50);
    expect(a.newAchievements).toEqual(['editor-saved']);
    expect(a.progress.events['editor-saved']).toBe(1);
    expect(a.progress.unlockedAt['editor-saved']).toBe(50);
    const b = applyEvent(a.progress, { type: 'editor-saved' }, 60);
    expect(b.newAchievements).toEqual([]);
    expect(b.progress.events['editor-saved']).toBe(2);
  });

  it('tutorial event marks the tutorial done; unknown events are ignored', () => {
    const r = applyEvent(emptyProgress(1), { type: 'tutorial-complete' });
    expect(r.progress.tutorialComplete).toBe(true);
    expect(r.newAchievements).toContain('tutorial-complete');
    const base = emptyProgress(1);
    expect(applyEvent(base, { type: 'nope' as never }).progress).toBe(base);
  });

  it('every event type maps to an achievement', () => {
    for (const t of ['calibrated', 'sheet-pasted', 'youtube-added', 'song-added'] as const) {
      expect(applyEvent(emptyProgress(1), { type: t }).newAchievements).toEqual([t]);
    }
  });
});

describe('mergeProgress', () => {
  it('never loses anything from either side', () => {
    let a = applyRun(emptyProgress(10), run({ at: day(1) })).progress;
    a = applyEvent(a, { type: 'editor-saved' }, day(1)).progress;
    let b = emptyProgress(5);
    b = applyRun(b, run({ songId: 's2', songTitle: 'Two', difficulty: 'pro', at: day(3) }, { maxCombo: 120 })).progress;
    b = applyRun(b, run({ songId: 's2', songTitle: 'Two', difficulty: 'pro', at: day(4) })).progress;
    const m = mergeProgress(a, b);
    expect(m.xp).toBe(Math.max(a.xp, b.xp));
    expect(m.stats.bestCombo).toBe(120);
    expect(Object.keys(m.songs).sort()).toEqual(['s1', 's2']);
    for (const id of [...a.achievements, ...b.achievements]) expect(m.unlockedAt[id]).toBeDefined();
    expect(m.unlockedAt['first-song']).toBe(Math.min(a.unlockedAt['first-song'], b.unlockedAt['first-song']));
    expect(m.events['editor-saved']).toBe(1);
    expect(m.streak).toMatchObject({ current: 2, best: 2, lastDay: dayKey(day(4)) });
    expect(m.createdAt).toBe(5);
    // Symmetric on the facts that matter.
    const n = mergeProgress(b, a);
    expect(n.xp).toBe(m.xp);
    expect(Object.keys(n.unlockedAt).sort()).toEqual(Object.keys(m.unlockedAt).sort());
    // Idempotent.
    expect(mergeProgress(m, m)).toEqual(m);
  });

  it('merges clears per song', () => {
    const a = emptyProgress(1);
    a.songs.x = { title: 'X', plays: 2, cleared: ['pro'], lastPlayed: 5 };
    const b = emptyProgress(1);
    b.songs.x = { title: '', plays: 7, cleared: ['beginner'], lastPlayed: 3 };
    expect(mergeProgress(a, b).songs.x).toEqual({ title: 'X', plays: 7, cleared: ['beginner', 'pro'], lastPlayed: 5 });
  });

  it('reevaluate picks up rules satisfied by merged stats', () => {
    const p = emptyProgress(1);
    p.stats.songsPlayed = 12;
    const r = reevaluate(p, 9);
    expect(r.newAchievements).toEqual(expect.arrayContaining(['first-song', 'songs-10']));
    expect(reevaluate(r.progress).newAchievements).toEqual([]);
  });
});

describe('export / import', () => {
  const sample = (): PlayerProgress => {
    let p = applyRun(emptyProgress(100), run()).progress;
    p = applyRun(p, run({ difficulty: 'pro', at: day(11) }, { grade: 'S', accuracy: 0.96, zeroActivations: 1 })).progress;
    return applyEvent(p, { type: 'youtube-added' }, day(11)).progress;
  };

  it('round-trips exactly', () => {
    const p = sample();
    const text = exportProgress(p, day(12));
    const doc = JSON.parse(text);
    expect(doc).toMatchObject({ format: 'guitar-zero-progress', version: 2, exportedAt: new Date(day(12)).toISOString() });
    expect(parseProgressExport(text)).toEqual(p);
  });

  it('imports a bare stage-3 record', () => {
    const p = parseProgressExport(JSON.stringify({ tutorialComplete: true, achievements: ['tutorial-complete'] }), 3);
    expect(p.unlockedAt['tutorial-complete']).toBe(3);
  });

  it('rejects files that are not backups', () => {
    expect(() => parseProgressExport('not json')).toThrow(ProgressImportError);
    expect(() => parseProgressExport('[1,2]')).toThrow(ProgressImportError);
    expect(() => parseProgressExport('{"hello":"world"}')).toThrow(ProgressImportError);
    expect(() => parseProgressExport('{"format":"something-else","progress":{}}')).toThrow(ProgressImportError);
    expect(() => parseProgressExport('{"format":"guitar-zero-progress","progress":5}')).toThrow(ProgressImportError);
  });

  it('reads a newer version, ignoring fields it does not know', () => {
    const p = sample();
    const doc = JSON.parse(exportProgress(p));
    doc.version = 99;
    doc.progress.futureField = { a: 1 };
    expect(parseProgressExport(JSON.stringify(doc))).toEqual(p);
  });

  it('file name and favourite song', () => {
    expect(exportFileName(day(12))).toBe('guitar-zero-progress-2026-06-12.json');
    const p = sample();
    expect(favouriteSong(p)).toEqual({ id: 's1', title: 'Song One', plays: 2 });
    expect(favouriteSong(emptyProgress())).toBeNull();
  });
});

describe('themes', () => {
  it('has the 3 original themes unlocked from the start and 5 unlockable ones, all with palettes', () => {
    expect(THEMES.length).toBe(8);
    for (const t of THEMES) expect(HIGHWAY_PALETTES[t.id]).toBeDefined();
    expect(unlockedThemes(emptyProgress())).toEqual(['neon', 'sunset', 'ice']);
    expect(THEMES.filter((t) => t.unlock.kind !== 'start').length).toBe(5);
  });

  it('unlocks by level and by achievement', () => {
    const p = emptyProgress();
    expect(isThemeUnlocked('midnight', p)).toBe(false);
    p.xp = xpForLevel(3);
    expect(isThemeUnlocked('midnight', p)).toBe(true);
    expect(isThemeUnlocked('deepsea', p)).toBe(false);
    p.unlockedAt['streak-7'] = 1;
    expect(isThemeUnlocked('aurora', p)).toBe(true);
    p.xp = xpForLevel(15);
    expect(unlockedThemes(p)).toEqual(['neon', 'sunset', 'ice', 'midnight', 'deepsea', 'vector', 'aurora']);
    expect(isThemeUnlocked('nope', p)).toBe(false);
  });

  it('describes unlock rules and falls back to neon for a locked choice', () => {
    expect(unlockText(THEMES.find((t) => t.id === 'deepsea')!)).toBe('Reach level 8');
    expect(unlockText(THEMES.find((t) => t.id === 'solar')!)).toBe('Achievement: Spotless');
    expect(effectiveTheme('aurora', emptyProgress())).toBe('neon');
    expect(effectiveTheme('sunset', emptyProgress())).toBe('sunset');
    expect(effectiveTheme('sunset', null)).toBe('sunset');
    expect(effectiveTheme('vector', null)).toBe('neon');
  });

  it('every palette keeps the highway readable: dark track, bright accents', () => {
    for (const [id, pal] of Object.entries(HIGHWAY_PALETTES)) {
      expect(contrast(pal.accent, pal.track), `${id} accent`).toBeGreaterThan(4.5);
      expect(contrast(pal.perfect, pal.track), `${id} perfect`).toBeGreaterThan(7);
      expect(contrast(pal.bg, '#000000'), `${id} bg`).toBeLessThan(1.3);
    }
  });
});
