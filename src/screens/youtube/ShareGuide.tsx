import { useMenuNav } from '../../ui/useMenuNav';
import type { CaptureErrorCode } from './ytMeta';

export type GuideProblem = CaptureErrorCode | 'no-activation' | 'stopped' | 'failed';

export interface GuideError {
  problem: GuideProblem;
  detail?: string;
}

/** Retry help for each way the share prompt can go wrong. `step` = which guide step to highlight. */
export const CAPTURE_HELP: Record<GuideProblem, { title: string; body: string; step?: 1 | 2 | 3 }> = {
  denied: {
    title: "Sharing didn't start",
    body: 'The share prompt was closed or blocked. Try again and click Share. If no prompt appears, click the screen-share icon in the address bar and allow it for this site.',
    step: 3,
  },
  'no-audio': {
    title: 'No sound came through',
    body: 'The tab was shared without its audio. Try again and switch on “Also share tab audio” before you click Share.',
    step: 2,
  },
  'wrong-surface': {
    title: "That's not this tab",
    body: 'You picked a window or the whole screen. Try again and choose This tab (Guitar Zero) — the scan only listens to this tab.',
    step: 1,
  },
  unsupported: {
    title: "This browser can't share tab audio",
    body: 'Use desktop Chrome or Edge, or go back and upload an audio file instead.',
  },
  'no-activation': {
    title: 'Needs a click or key press',
    body: 'Browsers only open the share prompt after a click or a key press — a gamepad button does not count. Click “Try again” or press Enter.',
  },
  ended: {
    title: 'Sharing stopped',
    body: 'Tab sharing ended before the scan could start. Try again and keep sharing until the scan finishes.',
  },
  stopped: {
    title: 'Sharing stopped',
    body: 'You stopped sharing (Chrome’s “Stop sharing” bar), so the scan was cancelled. Start again whenever you’re ready.',
  },
  failed: {
    title: "Couldn't start the capture",
    body: 'Something went wrong opening the share prompt. Try again.',
  },
};

function TabRowArt() {
  return (
    <div className="gz-share-art gz-share-art--tabs" aria-hidden="true">
      <span className="gz-share-art__tab is-on">
        <span className="gz-share-art__fav" />
        This tab
      </span>
      <span className="gz-share-art__tab">Window</span>
      <span className="gz-share-art__tab">Screen</span>
    </div>
  );
}

function ToggleArt() {
  return (
    <div className="gz-share-art gz-share-art--toggle" aria-hidden="true">
      <span className="gz-share-art__switch">
        <span />
      </span>
      <span>Also share tab audio</span>
    </div>
  );
}

function ButtonsArt() {
  return (
    <div className="gz-share-art gz-share-art--buttons" aria-hidden="true">
      <span className="gz-share-art__btn">Cancel</span>
      <span className="gz-share-art__btn is-on">Share</span>
    </div>
  );
}

/**
 * Step 3: what to do in Chrome's share prompt — shown BEFORE we open it.
 * `onOpenPicker` must call startTabCapture() synchronously (user activation).
 */
export function ShareGuide({
  error,
  busy,
  hearsScan = false,
  rate = 2,
  onOpenPicker,
  onBack,
}: {
  error: GuideError | null;
  busy: boolean;
  /** Browser can't mute the tab while it's captured (no suppressLocalAudioPlayback). */
  hearsScan?: boolean;
  /** Scan speed: 2 (quick scan) or 1 (full scan, stage 4). */
  rate?: number;
  onOpenPicker: () => void;
  onBack: () => void;
}) {
  const help = error ? CAPTURE_HELP[error.problem] : null;
  const blocked = error?.problem === 'unsupported';
  const nav = useMenuNav({
    count: 2,
    orientation: 'horizontal',
    enabled: !busy,
    isDisabled: (i) => i === 0 && blocked,
    onSelect: (i) => (i === 0 ? onOpenPicker() : onBack()),
    onBack,
  });
  const alertStep = help?.step;
  const steps: { n: 1 | 2 | 3; text: JSX.Element; art: JSX.Element }[] = [
    {
      n: 1,
      text: (
        <>
          Pick <strong>This tab</strong> <span className="gz-muted">(Guitar Zero)</span>
        </>
      ),
      art: <TabRowArt />,
    },
    {
      n: 2,
      text: (
        <>
          Turn on <strong>Also share tab audio</strong>
        </>
      ),
      art: <ToggleArt />,
    },
    {
      n: 3,
      text: (
        <>
          Click <strong>Share</strong> <span className="gz-muted">(or Allow)</span>
        </>
      ),
      art: <ButtonsArt />,
    },
  ];
  return (
    <div className="gz-yt-side gz-share">
      <p className="gz-small">Chrome will ask what to share. Here's what to pick:</p>
      <ol className="gz-share__steps">
        {steps.map((s) => (
          <li key={s.n} className={`gz-share__step ${alertStep === s.n ? 'is-alert' : ''}`}>
            <span className="gz-share__n" aria-hidden="true">
              {s.n}
            </span>
            <span className="gz-share__text">{s.text}</span>
            {s.art}
          </li>
        ))}
      </ol>
      {help && (
        <div className="gz-share__error" role="alert">
          <strong>{help.title}</strong>
          <p>{help.body}</p>
          {error?.detail && <p className="gz-muted gz-small">{error.detail}</p>}
        </div>
      )}
      {hearsScan ? (
        <p className="gz-warn gz-small" role="note">
          You'll hear the video{rate === 1 ? '' : ` at ${rate}x`} during the scan — this browser can't mute the tab while it's shared. Keep this tab open until the scan finishes.
        </p>
      ) : (
        !help && <p className="gz-muted gz-small">The tab goes quiet while it's shared — that's normal. Keep this tab open until the scan finishes.</p>
      )}
      <div className="gz-row">
        <button type="button" className="gz-btn" {...nav.itemProps(0)} disabled={busy || blocked}>
          {busy ? 'Waiting for Chrome…' : help ? 'Try again' : 'Open share prompt'}
        </button>
        <button type="button" className="gz-btn gz-btn--ghost" {...nav.itemProps(1)}>
          Back
        </button>
      </div>
    </div>
  );
}
