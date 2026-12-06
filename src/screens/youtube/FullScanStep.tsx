import { useMenuNav } from '../../ui/useMenuNav';
import type { FullScanProgress } from '../stems/fullScanJob';
import { StemsProgress, YT_STEPS } from '../stems/StemsProgress';

/** Full scan (1x) running: capture → chords + beats → separation → saved. */
export function FullScanStep({
  progress,
  error,
  tabMuted,
  onCancel,
  onRetry,
}: {
  progress: FullScanProgress;
  error: string | null;
  tabMuted: boolean;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const nav = useMenuNav({
    count: error ? 2 : 1,
    orientation: 'horizontal',
    onSelect: (i) => (error && i === 0 ? onRetry() : onCancel()),
    onBack: onCancel,
  });
  const capturing = progress.phase === 'capturing' || progress.phase === 'model';
  const paused = progress.scan?.status === 'paused';
  return (
    <div className="gz-yt-side gz-scan" aria-busy={!error}>
      {error ? (
        <>
          <p className="gz-warn" role="alert">
            The full scan didn't finish.
            <br />
            <small className="gz-muted">{error}</small>
          </p>
          <div className="gz-row">
            <button type="button" className="gz-btn" {...nav.itemProps(0)}>
              Try again
            </button>
            <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
              Back
            </button>
          </div>
        </>
      ) : (
        <>
          <StemsProgress progress={progress} steps={YT_STEPS} />
          <p className={`gz-scan__status ${paused ? 'gz-warn' : ''}`} aria-live="polite">
            {paused
              ? 'The video is paused — press play on the video to carry on.'
              : progress.scan?.phase === 'paused-ad'
                ? 'An ad is playing — the scan skips it; the backing stays silent where nothing was captured.'
                : capturing
                  ? 'Listening to the whole song at normal speed…'
                  : progress.phase === 'separating'
                    ? 'Tab sharing is off now. Separating the guitar on your device — only the backing track is kept, never the captured audio.'
                    : 'Almost there…'}
          </p>
          {capturing && (
            <p className="gz-muted gz-small">
              {tabMuted ? "The tab is muted while it's shared — that's normal." : "You'll hear the video while it's captured."} Keep this tab open. Stopping the share in Chrome's bar cancels the scan.
            </p>
          )}
          <div className="gz-row">
            <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(0)}>
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}
