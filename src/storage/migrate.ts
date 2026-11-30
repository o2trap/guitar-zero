/**
 * Bring stored songs up to the current schema without re-analysis.
 * - Charts saved before levels existed get `chart.levels` rebuilt from the raw chords.
 * - Best scores keyed by the old difficulty names move to the new ones.
 */
import { buildAllLevels } from '../analysis/difficulty';
import type { BestScore, Difficulty, Settings, SongRecord } from '../types';

const OLD_DIFFICULTY: Record<string, Difficulty> = { easy: 'beginner', medium: 'advanced', hard: 'pro' };

export function migrateDifficulty(d: unknown): Difficulty | undefined {
  if (d === 'beginner' || d === 'advanced' || d === 'pro') return d;
  return typeof d === 'string' ? OLD_DIFFICULTY[d] : undefined;
}

/** Returns the migrated record, or null if it was already current. */
export function migrateSong(rec: SongRecord): SongRecord | null {
  let changed = false;
  let chart = rec.chart;
  const levels = chart?.levels as Partial<SongRecord['chart']['levels']> | undefined;
  if (!levels || !levels.beginner || !levels.advanced || !levels.pro) {
    chart = { ...chart, levels: buildAllLevels(chart.chords, chart.beat, chart.duration) };
    changed = true;
  }
  let best = rec.best ?? {};
  const keys = Object.keys(best);
  if (keys.some((k) => OLD_DIFFICULTY[k])) {
    const next: Partial<Record<Difficulty, BestScore>> = {};
    for (const [k, v] of Object.entries(best) as [string, BestScore][]) {
      const d = migrateDifficulty(k);
      if (d && v && (!next[d] || v.score > next[d]!.score)) next[d] = v;
    }
    best = next;
    changed = true;
  }
  return changed ? { ...rec, chart, best } : null;
}

export function migrateSettingsDifficulty(raw: Partial<Settings> | undefined | null): Partial<Settings> | undefined | null {
  if (!raw) return raw;
  const d = migrateDifficulty(raw.difficulty);
  return d ? { ...raw, difficulty: d } : raw;
}
