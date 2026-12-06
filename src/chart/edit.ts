/**
 * Saving hand-fixed chords into a song record (pure apart from `buildAllLevels`).
 */
import { buildAllLevels } from '../analysis/difficulty';
import type { Chart, ChartSource, ChordEvent, SongRecord } from '../types';
import { mergeSame, sameChords, toTrack } from './track';

/** The automatic analysis chords for a chart (kept in `autoChords` once edited). */
export function automaticChords(chart: Chart): ChordEvent[] {
  return chart.autoChords ?? (chart.edited ? [] : chart.chords);
}

/** Can "Reset to automatic" do anything? */
export function hasAutomaticChords(chart: Chart): boolean {
  return automaticChords(chart).length > 0;
}

export interface ApplyEditOptions {
  /** Keep the best scores set on the old chords (default false = clear them). */
  keepScores: boolean;
  now?: number;
}

/**
 * The song with `chords` as its base chord track: levels rebuilt, the automatic chords kept in
 * `chart.autoChords`, `edited`/`source` set. Saving chords identical to the automatic ones (after
 * "Reset to automatic") marks the chart as not edited again.
 */
export function applyChordEdit(rec: SongRecord, chords: ChordEvent[], origin: ChartSource, opts: ApplyEditOptions): SongRecord {
  const chart = rec.chart;
  const auto = automaticChords(chart);
  const track = mergeSame(toTrack(chords, chart.duration));
  const backToAuto = auto.length > 0 && sameChords(track, mergeSame(toTrack(auto, chart.duration)));
  const base: Chart = { ...chart };
  delete base.editedAt;
  const next: Chart = backToAuto
    ? { ...base, chords: auto, edited: false, source: 'auto', autoChords: auto }
    : { ...base, chords: track, edited: true, source: origin === 'auto' ? 'user' : origin, autoChords: auto, editedAt: opts.now ?? Date.now() };
  next.levels = buildAllLevels(next.chords, next.beat, next.duration);
  return { ...rec, chart: next, best: opts.keepScores ? rec.best : {} };
}

/** Does the song have best scores the player might want to keep? */
export function hasBestScores(rec: SongRecord): boolean {
  return Object.values(rec.best ?? {}).some(Boolean);
}
