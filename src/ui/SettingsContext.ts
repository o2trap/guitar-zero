import { createContext, useContext } from 'react';
import { DEFAULT_SETTINGS, type Settings } from '../types';

export interface SettingsCtx {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}

export const SettingsContext = createContext<SettingsCtx>({ settings: DEFAULT_SETTINGS, update: () => undefined });

export function useSettings(): SettingsCtx {
  return useContext(SettingsContext);
}

/** Reduced motion if the user asked in Settings OR the OS asks. */
export function prefersReducedMotion(settings: Settings): boolean {
  if (settings.reducedMotion) return true;
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
