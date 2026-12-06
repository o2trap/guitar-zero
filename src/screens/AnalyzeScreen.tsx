import { useEffect, useRef, useState } from 'react';
import { sfx } from '../audio/sfx';
import { ScreenShell } from '../ui/ScreenShell';
import { titleFromFileName } from '../ui/format';
import { useMenuNav } from '../ui/useMenuNav';
import { runAnalyzeJob, STAGE_TEXT, type JobProgress, type JobResult } from './analyzeJob';
import { stemsBuilt } from './stems/stemsApi';

/**
 * Progress while a new file is analysed (skipped instantly if the same file —
 * same SHA-256 — is already stored).
 *
 * Stage 4: "Also remove the guitar" (Full scan) can be switched on while it analyses; the
 * separation then starts right after the chords are saved (`onFullScan`).
 */
export function AnalyzeScreen({
  file,
  onDone,
  onCancel,
  onFullScan,
}: {
  file: File;
  onDone: (r: JobResult) => void;
  onCancel: () => void;
  /** Continue with a full scan (stem separation) of the saved song. */
  onFullScan?: (r: JobResult) => void;
}) {
  const offerFull = !!onFullScan && stemsBuilt();
  const [alsoFull, setAlsoFull] = useState(false);
  const fullRef = useRef(false);
  fullRef.current = alsoFull;
  const fullCb = useRef(onFullScan);
  fullCb.current = onFullScan;
  const [progress, setProgress] = useState<JobProgress>({ stage: 'hash', progress: 0 });
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // One job per (file, attempt) even under StrictMode's double effects.
  const job = useRef<{ key: string; promise: Promise<JobResult>; abort: AbortController } | null>(null);
  const progressCb = useRef(setProgress);
  progressCb.current = setProgress;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const key = `${file.name}:${file.size}:${file.lastModified}:${attempt}`;
    if (job.current?.key !== key) {
      const abort = new AbortController();
      job.current = { key, abort, promise: runAnalyzeJob(file, (p) => progressCb.current(p), abort.signal) };
    }
    let cancelled = false;
    job.current.promise.then(
      (r) => {
        if (cancelled) return;
        sfx.play('go');
        setTimeout(() => {
          if (cancelled) return;
          if (fullRef.current && fullCb.current) fullCb.current(r);
          else doneRef.current(r);
        }, r.reused ? 0 : 500);
      },
      (err: unknown) => {
        if (cancelled) return;
        console.error(err);
        sfx.play('miss');
        setError(err instanceof Error && err.message ? err.message : 'Unknown error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [file, attempt]);

  const cancel = () => {
    job.current?.abort.abort();
    onCancel();
  };

  const withToggle = offerFull && !error;
  const nav = useMenuNav({
    count: error ? 2 : withToggle ? 2 : 1,
    orientation: 'horizontal',
    onSelect: (i) => {
      if (error && i === 0) {
        setError(null);
        setAttempt((a) => a + 1);
      } else if (withToggle && i === 0) {
        setAlsoFull((v) => !v);
        sfx.play('click');
      } else cancel();
    },
    onBack: cancel,
  });

  const pct = Math.round(progress.progress * 100);
  return (
    <ScreenShell title={progress.upgrade ? 'Upgrading chords' : 'Analysing'} hint="Esc cancel" className="gz-analyze">
      <div className="gz-panel gz-analyze__panel" aria-busy={!error}>
        <p className="gz-analyze__song">{titleFromFileName(file.name)}</p>
        {error ? (
          <>
            <p className="gz-warn" role="alert">
              We couldn't read this file. Try an MP3, WAV or M4A.
              <br />
              <small className="gz-muted">{error}</small>
            </p>
            <div className="gz-row">
              <button className="gz-btn" {...nav.itemProps(0)}>
                Try again
              </button>
              <button className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
                Back
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="gz-eq" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <span key={i} style={{ animationDelay: `${(i * 97) % 600}ms` }} />
              ))}
            </div>
            <div className="gz-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={STAGE_TEXT[progress.stage]}>
              <div className="gz-progress__fill" style={{ width: `${pct}%` }} />
            </div>
            <p className="gz-analyze__stage" aria-live="polite">
              {STAGE_TEXT[progress.stage]}… <span className="gz-muted">{pct}%</span>
            </p>
            <p className="gz-muted gz-small">
              {progress.upgrade
                ? 'This song is already in your library — re-analysing it with the improved chord engine (one-time). Your chord edits and best scores are kept.'
                : "Everything happens on your device. First analysis of a song can take a little while; after that it's instant."}
            </p>
            <div className="gz-row">
              {withToggle && (
                <button type="button" className={`gz-chip gz-fullscan-toggle ${alsoFull ? 'is-on' : ''}`} role="switch" aria-checked={alsoFull} {...nav.itemProps(0)}>
                  {alsoFull ? '✓ ' : ''}Also remove the guitar (Full scan)
                </button>
              )}
              <button className="gz-btn gz-btn--ghost" {...nav.itemProps(withToggle ? 1 : 0)}>
                Cancel
              </button>
            </div>
            {alsoFull && <p className="gz-muted gz-small">After the chords, the guitar is separated out on your device so you can play over a backing track. It can take a few minutes.</p>}
          </>
        )}
      </div>
    </ScreenShell>
  );
}
