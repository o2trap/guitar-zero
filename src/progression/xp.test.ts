import { describe, expect, it } from 'vitest';
import {
  DAILY_BONUS_XP,
  FIRST_CLEAR_XP,
  LEVEL_MULTIPLIER,
  MAX_LEVEL,
  MIN_RUN_XP,
  TITLES,
  isClear,
  levelForXp,
  levelProgress,
  runXp,
  titleForLevel,
  xpForLevel,
  type XpInput,
} from './xp';

const summary = (over: Partial<XpInput['summary']> = {}): XpInput['summary'] => ({
  score: 40_000,
  accuracy: 0.9,
  maxCombo: 80,
  grade: 'A',
  changes: { clean: 30 },
  ...over,
});
const input = (over: Partial<XpInput> = {}): XpInput => ({ summary: summary(), difficulty: 'beginner', practice: false, firstClear: false, daily: false, ...over });

describe('runXp', () => {
  it('adds score, accuracy, changes, combo and grade lines', () => {
    const r = runXp(input());
    const by = Object.fromEntries(r.lines.map((l) => [l.key, l.xp]));
    expect(by.score).toBe(Math.round(0.6 * Math.sqrt(40_000))); // 120
    expect(by.accuracy).toBe(Math.round(120 * 0.81)); // 97
    expect(by.changes).toBe(60);
    expect(by.combo).toBe(32);
    expect(by.grade).toBe(30);
    expect(r.total).toBe(120 + 97 + 60 + 32 + 30);
    expect(r.lines.reduce((n, l) => n + l.xp, 0)).toBe(r.total);
  });

  it('caps changes and combo', () => {
    const r = runXp(input({ summary: summary({ changes: { clean: 500 }, maxCombo: 9999 }) }));
    const by = Object.fromEntries(r.lines.map((l) => [l.key, l.xp]));
    expect(by.changes).toBe(120);
    expect(by.combo).toBe(100);
  });

  it('beginner < advanced < pro for the same run', () => {
    const b = runXp(input({ difficulty: 'beginner' })).total;
    const a = runXp(input({ difficulty: 'advanced' })).total;
    const p = runXp(input({ difficulty: 'pro' })).total;
    expect(b).toBeLessThan(a);
    expect(a).toBeLessThan(p);
    expect(p).toBe(Math.round(b * LEVEL_MULTIPLIER.pro));
  });

  it('better accuracy earns more', () => {
    expect(runXp(input({ summary: summary({ accuracy: 0.98 }) })).total).toBeGreaterThan(runXp(input({ summary: summary({ accuracy: 0.6 }) })).total);
  });

  it('practice runs earn 40 % and no first-clear bonus', () => {
    const full = runXp(input()).total;
    const prac = runXp(input({ practice: true, firstClear: true }));
    expect(prac.total).toBe(Math.round(full * 0.4));
    expect(prac.lines.some((l) => l.key === 'firstClear')).toBe(false);
    expect(prac.lines.find((l) => l.key === 'practice')?.xp).toBeLessThan(0);
  });

  it('first clear scales with the level; daily bonus is flat', () => {
    const base = runXp(input({ difficulty: 'pro' })).total;
    expect(runXp(input({ difficulty: 'pro', firstClear: true })).total - base).toBe(Math.round(FIRST_CLEAR_XP * LEVEL_MULTIPLIER.pro));
    expect(runXp(input({ difficulty: 'pro', daily: true })).total - base).toBe(DAILY_BONUS_XP);
    // Daily bonus applies to practice too.
    expect(runXp(input({ practice: true, daily: true })).total - runXp(input({ practice: true })).total).toBe(DAILY_BONUS_XP);
  });

  it('a terrible run still earns the minimum; junk input is safe', () => {
    const r = runXp(input({ summary: { score: 0, accuracy: 0, maxCombo: 0, grade: 'C' } }));
    expect(r.total).toBe(MIN_RUN_XP);
    const junk = runXp(input({ summary: { score: Number.NaN, accuracy: Number.POSITIVE_INFINITY, maxCombo: -5, grade: 'C' } }));
    expect(junk.total).toBe(MIN_RUN_XP);
  });
});

describe('isClear', () => {
  it('needs 50 % accuracy outside practice', () => {
    expect(isClear(0.5, false)).toBe(true);
    expect(isClear(0.49, false)).toBe(false);
    expect(isClear(1, true)).toBe(false);
  });
});

describe('level curve', () => {
  it('starts at 0 and is strictly increasing with growing steps', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(200);
    let prevStep = 0;
    for (let l = 2; l <= MAX_LEVEL; l++) {
      const step = xpForLevel(l) - xpForLevel(l - 1);
      expect(step).toBeGreaterThan(0);
      expect(step).toBeGreaterThanOrEqual(prevStep);
      prevStep = step;
    }
    expect(xpForLevel(MAX_LEVEL)).toBe(73_006);
    expect(xpForLevel(999)).toBe(xpForLevel(MAX_LEVEL));
  });

  it('levelForXp inverts xpForLevel', () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(-50)).toBe(1);
    expect(levelForXp(Number.NaN)).toBe(1);
    for (let l = 1; l <= MAX_LEVEL; l++) {
      expect(levelForXp(xpForLevel(l))).toBe(l);
      if (l > 1) expect(levelForXp(xpForLevel(l) - 1)).toBe(l - 1);
    }
    expect(levelForXp(10_000_000)).toBe(MAX_LEVEL);
    let prev = 1;
    for (let x = 0; x < 80_000; x += 137) {
      const l = levelForXp(x);
      expect(l).toBeGreaterThanOrEqual(prev);
      prev = l;
    }
  });

  it('levelProgress reports the bar to the next level', () => {
    const p = levelProgress(300);
    expect(p).toMatchObject({ level: 2, into: 100, span: 289, toNext: 189, max: false });
    expect(p.fraction).toBeCloseTo(100 / 289);
    expect(levelProgress(1e9)).toMatchObject({ level: MAX_LEVEL, fraction: 1, toNext: 0, max: true });
  });
});

describe('titles', () => {
  it('one title per band, original names', () => {
    expect(titleForLevel(1)).toBe('Open Strings');
    expect(titleForLevel(4)).toBe('Open Strings');
    expect(titleForLevel(15)).toBe('Barre Raider');
    expect(titleForLevel(37)).toBe('Fretboard Phantom');
    expect(titleForLevel(50)).toBe('Absolute Zero');
    expect(new Set(TITLES.map((t) => t.title)).size).toBe(TITLES.length);
    for (let i = 1; i < TITLES.length; i++) expect(TITLES[i].from).toBeGreaterThan(TITLES[i - 1].from);
  });
});
