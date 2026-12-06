import { useEffect, useRef, useState } from 'react';
import { sfx } from '../audio/sfx';
import type { RunResult } from '../storage/reanalysisQueue';
import { reanalysisQueue } from '../storage/reanalysisService';
import type { SongRecord } from '../types';
import { ScreenShell } from '../ui/ScreenShell';
import { useMenuNav } from '../ui/useMenuNav';
import { ProgressRing } from './SongCard';
import { useReanalysis } from './useReanalysis';

/**
 * One-time interstitial: "Upgrading chords with the new engine…" for an outdated song, with
 * progress. The work runs as a user-priority job in the background queue (it pre-empts whatever
 * the queue was doing), so leaving this screen doesn't lose it.
 *
 * - `skipLabel` / `onSkip`: "Play old chords" (pressed Play) — the job is paused while playing
 *   and finishes later in the background.
 * - `audio`: a re-picked file to analyse (chart-only songs whose audio couldn't be stored).
 */
export function UpgradeChordsScreen({
  song,
  audio,
  skipLabel,
  onUpgraded,
  onSkip,
  onBack,
}: {
  song: SongRecord;
  audio?: Blob;
  skipLabel: string;
  /** Finished (or turned out to be current already): the fresh record. */
  onUpgraded: (rec: SongRecord, changed: boolean) => void;
  onSkip: () => void;
  onBack: () => void;
}) {
  const snap = useReanalysis();
  const [failed, setFailed] = useState<string | null>(null);
  const doneRef = useRef(onUpgraded);
  doneRef.current = onUpgraded;
  const skipRef = useRef(onSkip);
  skipRef.current = onSkip;

  useEffect(() => {
    let cancelled = false;
    void reanalysisQueue()
      .runNow(song.id, { audio })
      .then((r: RunResult) => {
        if (cancelled) return;
        if (r.status === 'upgraded') {
          sfx.play('go');
          doneRef.current(r.record, r.outcome !== 'same');
        } else if (r.status === 'current') doneRef.current(r.record, false);
        else if (r.status === 'failed') {
          sfx.play('miss', 0.5);
          setFailed(r.error);
        } else skipRef.current();
      });
    return () => {
      cancelled = true;
    };
  }, [song.id, audio]);

  const nav = useMenuNav({
    count: 2,
    orientation: 'horizontal',
    onSelect: (i) => (i === 0 ? onSkip() : onBack()),
    onBack,
  });

  const job = snap.jobs[song.id];
  const progress = job?.state === 'running' ? job.progress : 0;
  const pct = Math.round(progress * 100);
  return (
    <ScreenShell title={failed ? "Couldn't upgrade" : 'Upgrading chords'} onBack={onBack} hint="Enter select · Esc back" className="gz-upgrade">
      <div className="gz-panel gz-upgrade__panel" aria-busy={!failed}>
        <p className="gz-upgrade__song">{song.title}</p>
        {failed ? (
          <p className="gz-warn" role="alert">
            The new chord engine couldn't analyse this song. Your old chords are kept — it will try again later.
            <br />
            <small className="gz-muted">{failed}</small>
          </p>
        ) : (
          <>
            <p aria-live="polite">Upgrading chords with the new engine… (one-time)</p>
            <span className="gz-upgrade__ring">
              <ProgressRing value={job?.state === 'running' ? progress : undefined} size={72} />
            </span>
            <div className="gz-progress" role="progressbar" aria-label="Chord upgrade" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <div className="gz-progress__fill" style={{ width: `${pct}%` }} />
            </div>
            <p className="gz-upgrade__pct">{pct}%</p>
            <p className="gz-muted gz-small">
              {song.chart.edited
                ? 'Your edited chords are kept; the new automatic chords are saved for "Reset to automatic".'
                : 'Everything happens on your device. Best scores are kept (marked "old chart").'}
            </p>
          </>
        )}
        <div className="gz-row">
          <button type="button" className="gz-btn" {...nav.itemProps(0)}>
            {skipLabel}
          </button>
          <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
            Back
          </button>
        </div>
      </div>
    </ScreenShell>
  );
}
