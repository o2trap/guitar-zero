import { useEffect, useRef, useState } from 'react';
import { sfx } from '../audio/sfx';
import { ScreenShell } from '../ui/ScreenShell';
import { titleFromFileName } from '../ui/format';
import { useMenuNav } from '../ui/useMenuNav';
import { runAnalyzeJob, STAGE_TEXT, type JobProgress, type JobResult } from './analyzeJob';

/**
 * Progress while a new file is analysed (skipped instantly if the same file —
 * same SHA-256 — is already stored).
 */
export function AnalyzeScreen({ file, onDone, onCancel }: { file: File; onDone: (r: JobResult) => void; onCancel: () => void }) {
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
        setTimeout(() => !cancelled && doneRef.current(r), r.reused ? 0 : 500);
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

  const nav = useMenuNav({
    count: error ? 2 : 1,
    orientation: 'horizontal',
    onSelect: (i) => {
      if (error && i === 0) {
        setError(null);
        setAttempt((a) => a + 1);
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
            <button className="gz-btn gz-btn--ghost" {...nav.itemProps(0)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </ScreenShell>
  );
}
