/**
 * Highway theme unlocks. The three stage-1 themes are always available (players may
 * already use them); the five stage-5 themes unlock by player level or achievement.
 */
import { achievementName } from './achievements';
import { HIGHWAY_PALETTES, DEFAULT_THEME } from '../game/highwayThemes';
import type { PlayerProgress } from './types';
import { levelForXp } from './xp';

export type ThemeUnlock = { kind: 'start' } | { kind: 'level'; level: number } | { kind: 'achievement'; id: string };

export interface ThemeInfo {
  id: string;
  name: string;
  blurb: string;
  unlock: ThemeUnlock;
}

export const THEMES: readonly ThemeInfo[] = [
  { id: 'neon', name: 'Neon', blurb: 'Cyan and violet on a purple grid. The original.', unlock: { kind: 'start' } },
  { id: 'sunset', name: 'Sunset', blurb: 'Coral and hot pink.', unlock: { kind: 'start' } },
  { id: 'ice', name: 'Ice', blurb: 'Cold blues and white.', unlock: { kind: 'start' } },
  { id: 'midnight', name: 'Midnight Arcade', blurb: 'Amber and pink under a striped sun.', unlock: { kind: 'level', level: 3 } },
  { id: 'deepsea', name: 'Deep Sea', blurb: 'Teal light over rolling waves.', unlock: { kind: 'level', level: 8 } },
  { id: 'solar', name: 'Solar Flare', blurb: 'Orange heat and scan lines.', unlock: { kind: 'achievement', id: 'first-s' } },
  { id: 'vector', name: 'Retro Vector', blurb: 'Green wireframe on pure black.', unlock: { kind: 'level', level: 15 } },
  { id: 'aurora', name: 'Aurora', blurb: 'Mint and violet curtains over a dot field.', unlock: { kind: 'achievement', id: 'streak-7' } },
];

export const THEME_BY_ID: ReadonlyMap<string, ThemeInfo> = new Map(THEMES.map((t) => [t.id, t]));

export function isThemeUnlocked(id: string, p: Pick<PlayerProgress, 'xp' | 'unlockedAt'>): boolean {
  const t = THEME_BY_ID.get(id);
  if (!t || !HIGHWAY_PALETTES[id]) return false;
  switch (t.unlock.kind) {
    case 'start':
      return true;
    case 'level':
      return levelForXp(p.xp) >= t.unlock.level;
    case 'achievement':
      return p.unlockedAt[t.unlock.id] !== undefined;
  }
}

export function unlockedThemes(p: Pick<PlayerProgress, 'xp' | 'unlockedAt'>): string[] {
  return THEMES.filter((t) => isThemeUnlocked(t.id, p)).map((t) => t.id);
}

/** "Reach level 8" / "Achievement: Spotless" / "Available from the start". */
export function unlockText(t: ThemeInfo): string {
  switch (t.unlock.kind) {
    case 'start':
      return 'Available from the start';
    case 'level':
      return `Reach level ${t.unlock.level}`;
    case 'achievement':
      return `Achievement: ${achievementName(t.unlock.id)}`;
  }
}

/** The theme to actually use: the chosen one if unlocked, else the default. */
export function effectiveTheme(chosen: string, p: Pick<PlayerProgress, 'xp' | 'unlockedAt'> | null): string {
  if (!p) return THEME_BY_ID.get(chosen)?.unlock.kind === 'start' ? chosen : DEFAULT_THEME;
  return isThemeUnlocked(chosen, p) ? chosen : DEFAULT_THEME;
}
