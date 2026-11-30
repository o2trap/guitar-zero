import { formatTime } from '../../ui/format';
import { useMenuNav } from '../../ui/useMenuNav';
import type { ScanPhase } from './ytBridge';
import { formatEta, scanEtaSeconds } from './ytMeta';

export interface ScanView {
  phase: ScanPhase;
  songTime: number;
  duration: number;
  coverage: number;
  /** Rate the scan really runs at (2, or the fastest the video allows). */
  rate: number;
  /** The video is paused (e.g. autoplay blocked): the user must press play. */
  pausedByPlayer: boolean;
  fillingGaps: boolean;
  /** 0..1 while analysing. */
  analysis: number | null;
}

const CHIPS: { phase: ScanPhase; label: string }[] = [
  { phase: 'capturing', label: 'Capturing' },
  { phase: 'paused-ad', label: 'Paused for ad' },
  { phase: 'buffering', label: 'Buffering' },
  { phase: 'analysing', label: 'Analysing' },
];

const STATUS: Record<ScanPhase, string> = {
  capturing: 'Listening to the video…',
  'paused-ad': 'An ad is playing — the scan skips it and carries on after.',
  buffering: 'YouTube is buffering — waiting for the video.',
  analysing: 'Working out the chords and beat…',
  done: 'Done!',
};

/** Step 4: the quick scan is running (video plays at 2x above / beside this panel). */
export function ScanStep({
  view,
  error,
  tabMuted,
  onCancel,
  onRetry,
}: {
  view: ScanView;
  error: string | null;
  /** The browser mutes this tab while it's captured (suppressLocalAudioPlayback). */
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
  const pct = Math.round(Math.min(1, Math.max(0, view.coverage)) * 100);
  const listening = view.phase !== 'analysing' && view.phase !== 'done';
  const eta = listening ? scanEtaSeconds(view.songTime, view.duration, view.rate) : null;
  const status = view.pausedByPlayer
    ? 'The video is paused — press play on the video to carry on.'
    : view.fillingGaps && view.phase === 'capturing'
      ? 'Re-listening to a few bits the first pass missed…'
      : view.phase === 'analysing' && view.analysis !== null
        ? `${STATUS.analysing} ${Math.round(view.analysis * 100)}%`
        : STATUS[view.phase];
  return (
    <div className="gz-yt-side gz-scan" aria-busy={!error}>
      {error ? (
        <>
          <p className="gz-warn" role="alert">
            The scan didn't finish.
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
          <ul className="gz-scan__chips" aria-label="Scan status">
            {CHIPS.map((c) => (
              <li key={c.phase} className={`gz-scan__chip gz-scan__chip--${c.phase} ${view.phase === c.phase ? 'is-on' : ''}`} aria-current={view.phase === c.phase ? 'step' : undefined}>
                {c.label}
              </li>
            ))}
          </ul>
          <div
            className={`gz-progress gz-scan__bar ${view.phase === 'analysing' ? 'is-working' : ''}`}
            role="progressbar"
            aria-label="Song covered"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="gz-progress__fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="gz-scan__meta">
            <span>
              {formatTime(view.songTime)} <span className="gz-muted">/ {view.duration > 0 ? formatTime(view.duration) : '—'}</span>
            </span>
            <span>{pct}% covered</span>
            <span>{listening ? `About ${formatEta(eta)} left` : view.phase === 'done' ? 'Saving…' : 'Almost there'}</span>
          </div>
          <p className={`gz-scan__status ${view.pausedByPlayer ? 'gz-warn' : ''}`} aria-live="polite">
            {status}
          </p>
          <p className="gz-muted gz-small">
            {tabMuted
              ? "The tab is muted while it's shared — that's normal."
              : "Your browser can't mute the tab while it's shared, so you'll hear the video at double speed — that's expected."}{' '}
            Keep this tab open. Stopping the share in Chrome's bar cancels the scan.
          </p>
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
