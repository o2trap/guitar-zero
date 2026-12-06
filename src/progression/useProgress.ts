import { useEffect, useState } from 'react';
import { cachedProgress, loadPlayerProgress, onProgressChange } from './service';
import { effectiveTheme } from './themes';
import type { PlayerProgress } from './types';

/** The player's progress record, kept up to date with every write. Null while loading. */
export function usePlayerProgress(): PlayerProgress | null {
  const [p, setP] = useState<PlayerProgress | null>(() => cachedProgress());
  useEffect(() => {
    let alive = true;
    const off = onProgressChange((next) => alive && setP(next));
    void loadPlayerProgress().then((next) => alive && setP(next));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return p;
}

/** The highway theme to use: the chosen one if unlocked, else the default. */
export function useEffectiveTheme(chosen: string): string {
  const p = usePlayerProgress();
  return effectiveTheme(chosen, p);
}
