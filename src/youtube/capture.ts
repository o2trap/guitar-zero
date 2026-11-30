/**
 * Capture the audio of OUR OWN tab (where the YouTube embed plays) with getDisplayMedia.
 *
 * Never downloads or fetches YouTube media: the browser asks the user for permission to share
 * this tab, and we analyse what the tab is already playing.
 *
 * Must be called from a user gesture (click/keypress handler, before any `await`), or Chrome
 * rejects with InvalidStateError/NotAllowedError. The user must tick "Also share tab audio".
 *
 * Chrome requires `video: true` for tab capture; we validate the surface and stop the video track
 * straight away. With `suppressLocalAudioPlayback` (Chrome 109+) the tab is muted locally while
 * captured, so the user doesn't hear the 2x scan; DON'T mute the YouTube player instead (that
 * would make the captured audio silent).
 */

export type CaptureErrorCode =
  | 'denied' // user cancelled / permission blocked / no user gesture
  | 'no-audio' // shared without "Also share tab audio"
  | 'wrong-surface' // shared a window/screen or another tab
  | 'unsupported' // no getDisplayMedia / constraints not supported
  | 'ended' // capture stopped (user clicked "Stop sharing") while it was needed
  | 'failed'; // anything else

export class CaptureError extends Error {
  readonly code: CaptureErrorCode;
  constructor(code: CaptureErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'CaptureError';
    this.code = code;
    if (options && 'cause' in options) (this as { cause?: unknown }).cause = options.cause;
  }
}

export interface TabCapture {
  stream: MediaStream;
  audioTrack: MediaStreamTrack;
  /** Whether the browser mutes the tab locally while capturing (else the user hears the scan). */
  localPlaybackSuppressed: boolean;
  /** Stop all tracks (idempotent). */
  stop(): void;
  /** Called once when capture ends for any reason other than `stop()` (e.g. "Stop sharing"). Returns unsubscribe. */
  onEnded(cb: () => void): () => void;
  readonly ended: boolean;
}

/** Minimal MediaDevices surface we use (injectable for tests). */
export interface DisplayMediaDevices {
  getDisplayMedia(constraints: unknown): Promise<MediaStream>;
  getSupportedConstraints?(): Record<string, boolean | undefined>;
  setCaptureHandleConfig?(config: { handle?: string; exposeOrigin?: boolean; permittedOrigins?: string[] }): void;
}

export interface StartTabCaptureOptions {
  mediaDevices?: DisplayMediaDevices;
}

/** Build the getDisplayMedia constraints (exported for tests/diagnostics). */
export function displayMediaConstraints(suppressSupported: boolean): Record<string, unknown> {
  const audio: Record<string, unknown> = {
    // Analysis wants the raw signal.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  if (suppressSupported) audio.suppressLocalAudioPlayback = true;
  return {
    video: true, // Chrome requires video for tab capture; stopped right after validation.
    audio,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    systemAudio: 'exclude',
    surfaceSwitching: 'exclude', // no "Share this tab instead" button mid-scan
    monitorTypeSurfaces: 'exclude',
  };
}

export async function startTabCapture(options: StartTabCaptureOptions = {}): Promise<TabCapture> {
  const md: DisplayMediaDevices | undefined =
    options.mediaDevices ??
    (typeof navigator !== 'undefined' ? (navigator.mediaDevices as unknown as DisplayMediaDevices | undefined) : undefined);
  if (!md || typeof md.getDisplayMedia !== 'function') {
    throw new CaptureError('unsupported', 'This browser cannot capture tabs. Use desktop Chrome or Edge.');
  }
  let suppress = false;
  try {
    suppress = !!md.getSupportedConstraints?.().suppressLocalAudioPlayback;
  } catch {
    suppress = false;
  }

  // Capture Handle (Chrome 102+): tag this tab so we can verify the user shared THIS tab.
  let handle: string | null = null;
  if (typeof md.setCaptureHandleConfig === 'function' && typeof location !== 'undefined') {
    try {
      handle = `gz-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
      md.setCaptureHandleConfig({ handle, exposeOrigin: true, permittedOrigins: [location.origin] });
    } catch {
      handle = null;
    }
  }

  let stream: MediaStream;
  try {
    stream = await md.getDisplayMedia(displayMediaConstraints(suppress));
  } catch (err) {
    throw mapGetDisplayMediaError(err);
  }

  const stopAll = () => stream.getTracks().forEach((t) => t.stop());
  const videoTrack = stream.getVideoTracks()[0];
  const audioTrack = stream.getAudioTracks()[0];

  const surface = videoTrack?.getSettings?.().displaySurface;
  if (videoTrack && surface !== undefined && surface !== 'browser') {
    stopAll();
    throw new CaptureError('wrong-surface', 'Please share this browser tab (not a window or the whole screen).');
  }
  if (!videoTrack && !audioTrack) {
    stopAll();
    throw new CaptureError('failed', 'The browser returned an empty capture.');
  }
  if (handle && videoTrack) {
    const got = (videoTrack as MediaStreamTrack & { getCaptureHandle?: () => { handle?: string } | null }).getCaptureHandle?.();
    // Only fail on a positive mismatch; a null handle means "unknown" (API quirks), not "wrong".
    if (got && typeof got.handle === 'string' && got.handle !== '' && got.handle !== handle) {
      stopAll();
      throw new CaptureError('wrong-surface', 'Please share THIS tab (the one with Guitar Zero), not another tab.');
    }
  }
  if (!audioTrack) {
    stopAll();
    throw new CaptureError('no-audio', 'No tab audio was shared. Try again and turn on "Also share tab audio".');
  }

  // We only need audio: stop video right away (saves CPU; the audio track keeps running).
  stream.getVideoTracks().forEach((t) => {
    t.stop();
    stream.removeTrack(t);
  });

  const endedCbs = new Set<() => void>();
  let ended = false;
  let stoppedByUs = false;
  const fireEnded = () => {
    if (ended) return;
    ended = true;
    if (stoppedByUs) return;
    endedCbs.forEach((cb) => {
      try {
        cb();
      } catch {
        // listener errors must not break the others
      }
    });
  };
  audioTrack.addEventListener('ended', fireEnded);

  const settings = audioTrack.getSettings?.() as MediaTrackSettings & { suppressLocalAudioPlayback?: boolean };
  return {
    stream,
    audioTrack,
    localPlaybackSuppressed: settings?.suppressLocalAudioPlayback ?? suppress,
    stop() {
      stoppedByUs = true;
      stopAll();
      fireEnded();
    },
    onEnded(cb) {
      endedCbs.add(cb);
      return () => endedCbs.delete(cb);
    },
    get ended() {
      return ended || audioTrack.readyState === 'ended';
    },
  };
}

function mapGetDisplayMediaError(err: unknown): CaptureError {
  const name = (err as { name?: string } | null)?.name ?? '';
  const msg = (err as { message?: string } | null)?.message ?? String(err);
  switch (name) {
    case 'NotAllowedError':
    case 'AbortError':
    case 'SecurityError':
      return new CaptureError('denied', 'Tab sharing was cancelled or blocked.', { cause: err });
    case 'InvalidStateError':
      return new CaptureError('denied', 'Tab sharing must be started by a click. Please try again.', { cause: err });
    case 'NotSupportedError':
    case 'TypeError':
      return new CaptureError('unsupported', `Tab capture is not supported here (${msg}).`, { cause: err });
    case 'NotFoundError':
    case 'NotReadableError':
    default:
      return new CaptureError('failed', `Could not start tab capture (${msg}).`, { cause: err });
  }
}
