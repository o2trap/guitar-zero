import { useCallback, useEffect, useState } from 'react';
import { countSongs } from '../storage/db';
import { backingUsage } from '../storage/stems';
import { getUsage, isIOSSafari, isPersisted, isStandalone, type StorageUsage } from '../storage/persist';

export interface StorageInfo {
  songs: number | null;
  usage: StorageUsage | null;
  persisted: boolean;
  /** iOS Safari in a normal tab: songs may be wiped after 7 days without a visit. */
  showSafariTip: boolean;
  /** Stage 4: stored backing tracks (guitar removed). */
  backings: { count: number; bytes: number } | null;
}

export function useStorageInfo(): [StorageInfo, () => void] {
  const [info, setInfo] = useState<StorageInfo>({ songs: null, usage: null, persisted: false, showSafariTip: false, backings: null });
  const refresh = useCallback(() => {
    void Promise.all([countSongs().catch(() => null), getUsage(), isPersisted(), backingUsage().catch(() => null)]).then(([songs, usage, persisted, backings]) =>
      setInfo({ songs, usage, persisted, showSafariTip: isIOSSafari() && !isStandalone(), backings }),
    );
  }, []);
  useEffect(refresh, [refresh]);
  return [info, refresh];
}
