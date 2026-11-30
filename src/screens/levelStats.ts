import type { LevelChart } from '../types';

export interface LevelStats {
  chords: number;
  strums: number;
  /** Average strums per second over the playable span. */
  perSecond: number;
}

export function levelStats(level: LevelChart | undefined): LevelStats {
  if (!level) return { chords: 0, strums: 0, perSecond: 0 };
  const chords = new Set(level.chords.map((c) => c.chord).filter((c) => c && c !== 'N')).size;
  const times = level.strums.map((s) => s.time);
  const strums = times.length;
  const span = strums > 1 ? Math.max(...times) - Math.min(...times) : 0;
  return { chords, strums, perSecond: span > 0 ? strums / span : 0 };
}

export function formatLevelStats(s: LevelStats): string {
  const parts = [`${s.chords} chord${s.chords === 1 ? '' : 's'}`, `${s.strums} strum${s.strums === 1 ? '' : 's'}`];
  if (s.perSecond > 0) parts.push(`~${s.perSecond.toFixed(1)} strums/s`);
  return parts.join(' · ');
}
