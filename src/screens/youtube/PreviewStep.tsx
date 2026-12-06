import { formatTime } from '../../ui/format';
import { useMenuNav } from '../../ui/useMenuNav';

export const THIRD_PARTY_NOTICE =
  "YouTube is a third-party service; Google's terms and privacy policy apply. Guitar Zero never downloads YouTube audio — it listens to this tab while the video plays.";

/** Step 2: the embed is showing; confirm the video, read the notice, pick a scan mode. */
export function PreviewStep({
  title,
  duration,
  error,
  onQuickScan,
  onChangeVideo,
  rescan = false,
}: {
  title: string;
  duration: number;
  error?: string | null;
  onQuickScan: () => void;
  onChangeVideo: () => void;
  /** Scanning a stored song again (chord-engine upgrade): explain what's kept; "Back" instead of "Change video". */
  rescan?: boolean;
}) {
  const nav = useMenuNav({
    count: 3,
    isDisabled: (i) => i === 1 || (i === 0 && !!error),
    onSelect: (i) => (i === 0 ? onQuickScan() : onChangeVideo()),
    onBack: onChangeVideo,
  });
  const half = duration > 0 ? formatTime(duration / 2) : null;
  return (
    <div className="gz-yt-side">
      <h2 className="gz-yt-side__title">{title || (error ? 'Video unavailable' : 'Loading video…')}</h2>
      {duration > 0 && <p className="gz-muted gz-small">Length {formatTime(duration)}</p>}
      {error && (
        <p className="gz-warn" role="alert">
          {error}
        </p>
      )}
      {rescan && <p className="gz-tip">Rescanning with the improved chord engine. Your chord edits, title and best scores are kept.</p>}
      <p className="gz-yt-notice" role="note">
        <span className="gz-yt-notice__icon" aria-hidden="true">
          i
        </span>
        <span>
          {THIRD_PARTY_NOTICE}{' '}
          <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer" tabIndex={-1}>
            Terms
          </a>{' '}
          ·{' '}
          <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer" tabIndex={-1}>
            Privacy
          </a>
        </span>
      </p>
      <h3 className="gz-subheading">Scan mode</h3>
      <div className="gz-modes" role="radiogroup" aria-label="Scan mode">
        <button type="button" className="gz-mode" role="radio" aria-checked={true} {...nav.itemProps(0)}>
          <span className="gz-mode__rate">2x</span>
          <span className="gz-mode__body">
            <span className="gz-mode__name">Quick scan</span>
            <span className="gz-mode__desc">Chords + beats. Takes about half the song's length{half ? ` (~${half})` : ''}.</span>
          </span>
        </button>
        <button type="button" className="gz-mode" role="radio" aria-checked={false} {...nav.itemProps(1)}>
          <span className="gz-mode__rate">1x</span>
          <span className="gz-mode__body">
            <span className="gz-mode__name">Full scan</span>
            <span className="gz-mode__desc">Coming soon: separates the guitar out (stage 4).</span>
          </span>
        </button>
      </div>
      <div className="gz-row">
        <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(2)}>
          {rescan ? 'Back' : 'Change video'}
        </button>
      </div>
    </div>
  );
}
