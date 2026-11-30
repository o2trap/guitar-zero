import { useCallback, useEffect, useState } from 'react';
import { countSongs } from '../storage/db';
import { getUsage, isIOSSafari, isPersisted, isStandalone, type StorageUsage } from '../storage/persist';

export interface StorageInfo {
  songs: number | null;
  usage: StorageUsage | null;
  persisted: boolean;
  /** iOS Safari in a normal tab: songs may be wiped after 7 days without a visit. */
  showSafariTip: boolean;
}

export function useStorageInfo(): [StorageInfo, () => void] {
  const [info, setInfo] = useState<StorageInfo>({ songs: null, usage: null, persisted: false, showSafariTip: false });
  const refresh = useCallback(() => {
    void Promise.all([countSongs().catch(() => null), getUsage(), isPersisted()]).then(([songs, usage, persisted]) =>
      setInfo({ songs, usage, persisted, showSafariTip: isIOSSafari() && !isStandalone() }),
    );
  }, []);
  useEffect(refresh, [refresh]);
  return [info, refresh];
}
