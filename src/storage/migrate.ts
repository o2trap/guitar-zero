/**
 * Bring stored songs up to the current schema without re-analysis.
 * - Charts saved before levels existed get `chart.levels` rebuilt from the raw chords.
 * - Best scores keyed by the old difficulty names move to the new ones.
 * - Chord-editor fields (`edited`, `source`, `autoChords`) are filled in / sanitised.
 *
 * Plus the rule for RE-analysis (`applyReanalysis`): a user-edited chart is never overwritten.
 */
import { buildAllLevels } from '../analysis/difficulty';
import type { BestScore, Chart, ChartSource, ChordEvent, Difficulty, Settings, SongRecord } from '../types';

const SOURCES: readonly ChartSource[] = ['auto', 'user', 'sheet'];

function isChordList(v: unknown): v is ChordEvent[] {
  return Array.isArray(v) && v.every((e) => e && typeof e === 'object' && typeof (e as ChordEvent).time === 'number' && typeof (e as ChordEvent).chord === 'string');
}

/** Chord-editor fields: charts from before the editor become `{ edited: false, source: 'auto' }`. Returns null if already fine. */
export function migrateChartEditFields(chart: Chart): Chart | null {
  const edited = chart.edited === true;
  const source: ChartSource = SOURCES.includes(chart.source as ChartSource) ? (chart.source as ChartSource) : edited ? 'user' : 'auto';
  const fixedSource: ChartSource = edited && source === 'auto' ? 'user' : !edited && source !== 'auto' ? 'auto' : source;
  const badAuto = chart.autoChords !== undefined && !isChordList(chart.autoChords);
  if (chart.edited === edited && chart.source === fixedSource && !badAuto) return null;
  const next: Chart = { ...chart, edited, source: fixedSource };
  if (badAuto) delete next.autoChords;
  return next;
}

/**
 * Merge a fresh automatic analysis (e.g. after an `ANALYSIS_VERSION` bump) into a stored song.
 *
 * - Not edited: the fresh chart replaces the old one (best scores are kept by the caller's choice
 *   of record; this only touches `chart`).
 * - Edited by the player (`chart.edited`): the player's chords, beat grid and levels are KEPT;
 *   only `autoChords` (what "Reset to automatic" restores) and `version` are updated, so the song
 *   isn't re-analysed again.
 */
export function applyReanalysis(rec: SongRecord, fresh: Chart): SongRecord {
  const old = rec.chart;
  if (!old?.edited) {
    return { ...rec, chart: { ...fresh, edited: false, source: 'auto' } };
  }
  return { ...rec, chart: { ...old, autoChords: fresh.chords, version: fresh.version } };
}

/** Does a stored chart predate the current analysis version? (Edited charts too: their `autoChords` get refreshed.) */
export function needsReanalysis(chart: Chart, currentVersion: number): boolean {
  return !(chart.version >= currentVersion);
}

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
  const withEdit = migrateChartEditFields(chart);
  if (withEdit) {
    chart = withEdit;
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
