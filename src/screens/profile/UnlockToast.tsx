import { useEffect, useState } from 'react';
import { sfx } from '../../audio/sfx';
import { ACHIEVEMENT_BY_ID } from '../../progression/achievements';
import { onUnlock } from '../../progression/events';
import { THEME_BY_ID } from '../../progression/themes';

interface Toast {
  id: number;
  kicker: string;
  name: string;
}

let nextId = 1;

/**
 * App-wide unlock toast for achievements/themes earned outside a run (editor saved, song
 * added, calibration…). Toasts queue while `suppressed` (play and results show their own).
 */
export function UnlockToast({ suppressed }: { suppressed: boolean }) {
  const [queue, setQueue] = useState<Toast[]>([]);

  useEffect(
    () =>
      onUnlock((n) => {
        const items: Toast[] = [
          ...n.achievements.map((id) => ({ id: nextId++, kicker: 'Achievement unlocked', name: ACHIEVEMENT_BY_ID.get(id)?.name ?? id })),
          ...n.themes.map((id) => ({ id: nextId++, kicker: 'New highway theme', name: THEME_BY_ID.get(id)?.name ?? id })),
        ];
        setQueue((q) => [...q, ...items]);
      }),
    [],
  );

  const current = suppressed ? undefined : queue[0];
  useEffect(() => {
    if (!current) return;
    sfx.play('unlock', 0.6);
    const t = window.setTimeout(() => setQueue((q) => q.slice(1)), 3600);
    return () => window.clearTimeout(t);
  }, [current]);

  if (!current) return null;
  return (
    <div key={current.id} className="gz-toast gz-toast--unlock" role="status" aria-live="polite">
      <span className="gz-toast__kicker">{current.kicker}</span>
      <span className="gz-toast__name">{current.name}</span>
    </div>
  );
}
