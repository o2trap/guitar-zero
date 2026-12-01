// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { openDB } from 'idb';
import { closeDB, completeTutorial, loadProgress, loadProgressRaw, loadSettings, saveSettings } from '../storage/db';
import type { ScoreSummary } from '../types';
import { emitProgressEvent, onUnlock } from './events';
import { exportProgress, parseProgressExport } from './progress';
import { importProgress, loadPlayerProgress, onProgressChange, recordEvent, recordRun } from './service';
import type { RunRecord } from './types';

const summary: ScoreSummary = {
  score: 30_000,
  maxCombo: 60,
  perfect: 50,
  good: 5,
  miss: 5,
  total: 60,
  strumAccuracy: 0.875,
  changes: { clean: 10, missed: 2, total: 12, accuracy: 0.83, chordChecked: false },
  accuracy: 0.86,
  grade: 'A',
  stars: 4,
};
const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  songId: 'abc',
  songTitle: 'Abc',
  difficulty: 'advanced',
  summary,
  practice: false,
  input: 'tap',
  minSpeed: 1,
  playedSec: 100,
  at: Date.now(),
  ...over,
});

/** Write a raw value under a settings key, as an older app version would have. */
/** The stored DB version (at least 2): other features may have upgraded the schema since stage 3. */
async function dbVersion(): Promise<number> {
  const found = (await indexedDB.databases()).find((d) => d.name === 'guitar-zero');
  return Math.max(2, found?.version ?? 2);
}

async function putRaw(key: string, value: unknown) {
  await closeDB();
  const d = await openDB('guitar-zero', await dbVersion(), {
    upgrade(db) {
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    },
  });
  await d.put('settings', value, key);
  d.close();
}

async function getRaw(key: string): Promise<unknown> {
  await closeDB();
  const d = await openDB('guitar-zero', await dbVersion());
  const v = await d.get('settings', key);
  d.close();
  return v;
}

afterEach(async () => {
  await closeDB();
  indexedDB.deleteDatabase('guitar-zero');
});

describe('progress storage', () => {
  it('migrates the stage-3 record on first write and keeps an untouched backup', async () => {
    const v1 = { tutorialComplete: true, achievements: ['tutorial-complete'] };
    await putRaw('progress', v1);
    const loaded = await loadPlayerProgress();
    expect(loaded.unlockedAt['tutorial-complete']).toBeTypeOf('number');
    const r = await recordRun(run());
    expect(r).not.toBeNull();
    expect(r!.progress.achievements.slice(0, 2)).toEqual(['tutorial-complete', 'first-song']);
    expect(await getRaw('progress-v1-backup')).toEqual(v1);
    const stored = (await getRaw('progress')) as Record<string, unknown>;
    expect(stored.version).toBe(2);
    expect(stored.tutorialComplete).toBe(true);
    // The stage-3 reader still works on the new record.
    expect(await loadProgress()).toEqual({ tutorialComplete: true, achievements: ['tutorial-complete', ...r!.outcome.newAchievements] });
  });

  it('keeps fields it does not know (from a newer version)', async () => {
    await putRaw('progress', { version: 2, xp: 500, futureThing: { keep: true } });
    await recordRun(run());
    const stored = (await getRaw('progress')) as Record<string, unknown>;
    expect(stored.futureThing).toEqual({ keep: true });
    expect(stored.xp as number).toBeGreaterThan(500);
  });

  it("stage-3 completeTutorial keeps stage-5 XP and stats", async () => {
    const r = await recordRun(run());
    const xp = r!.progress.xp;
    const { newAchievement } = await completeTutorial();
    expect(newAchievement).toBe(true);
    const p = await loadPlayerProgress();
    expect(p.xp).toBe(xp);
    expect(p.stats.songsPlayed).toBe(1);
    expect(p.tutorialComplete).toBe(true);
    expect(p.unlockedAt['tutorial-complete']).toBeTypeOf('number');
  });

  it('progress lives next to the settings without disturbing them', async () => {
    await saveSettings({ ...(await loadSettings()), highwayTheme: 'sunset' });
    await recordEvent({ type: 'calibrated' });
    expect((await loadSettings()).highwayTheme).toBe('sunset');
    expect((await loadPlayerProgress()).events.calibrated).toBe(1);
  });

  it('runs accumulate across restarts', async () => {
    await recordRun(run());
    await closeDB();
    const second = await recordRun(run({ songId: 'def' }));
    expect(second!.progress.stats.songsPlayed).toBe(2);
    expect(second!.outcome.xpBefore).toBeGreaterThan(0);
  });

  it('event bus: serialises events, announces unlocks once, notifies listeners', async () => {
    const notices: string[][] = [];
    const offU = onUnlock((n) => notices.push(n.achievements));
    let changes = 0;
    const offC = onProgressChange(() => changes++);
    const [a, b] = await Promise.all([emitProgressEvent({ type: 'editor-saved' }), emitProgressEvent({ type: 'editor-saved' })]);
    expect(a.achievements).toEqual(['editor-saved']);
    expect(b.achievements).toEqual([]);
    expect(notices).toEqual([['editor-saved']]);
    expect(changes).toBe(2);
    expect((await loadPlayerProgress()).events['editor-saved']).toBe(2);
    offU();
    offC();
  });

  it('import merges a backup and never loses local progress', async () => {
    await recordRun(run());
    const local = await loadPlayerProgress();
    // A backup from another device with more XP and another achievement.
    const other = parseProgressExport(exportProgress({ ...local, xp: local.xp + 5000, unlockedAt: { ...local.unlockedAt, 'sheet-pasted': 1 }, achievements: [...local.achievements, 'sheet-pasted'] }));
    const merged = await importProgress(other);
    expect(merged.xp).toBe(local.xp + 5000);
    expect(merged.unlockedAt['sheet-pasted']).toBe(1);
    expect(merged.unlockedAt['first-song']).toBe(local.unlockedAt['first-song']);
    // Importing an older/smaller backup doesn't reduce anything.
    const back = await importProgress(parseProgressExport(exportProgress(local)));
    expect(back.xp).toBe(merged.xp);
    expect(await loadProgressRaw()).toMatchObject({ xp: merged.xp });
  });
});
