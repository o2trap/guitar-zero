/**
 * YouTube IFrame Player API wrapper.
 *
 * - `loadYouTubeApi()` injects https://www.youtube.com/iframe_api once (shared promise; retried
 *   on failure).
 * - `createPlayer()` builds the iframe itself (privacy-enhanced host www.youtube-nocookie.com,
 *   `allow="autoplay; encrypted-media; picture-in-picture"`, `enablejsapi=1`, `origin`) inside
 *   `el` and hands it to `YT.Player`, then resolves once the player is ready. `el` itself is never
 *   replaced, so it can be a React-managed element.
 *
 * We never fetch or download YouTube media; this is the official embed only.
 */
import type { YT, YTRawPlayer } from './yt';
import { isValidVideoId } from './videoId';

export type { YT } from './yt';

export const YT_API_SRC = 'https://www.youtube.com/iframe_api';
export const YT_EMBED_HOST = 'https://www.youtube-nocookie.com';

/** `getPlayerState()` values. */
export const YT_STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;
export type YtState = (typeof YT_STATE)[keyof typeof YT_STATE];

export type YtErrorCode =
  | 'invalid-id' // bad id / YT error 2
  | 'html5' // YT error 5
  | 'not-found' // YT error 100: removed or private
  | 'embed-blocked' // YT errors 101/150 (owner disallows embedding), 153 (missing referrer)
  | 'api-load-failed'
  | 'timeout'
  | 'unknown';

export class YtError extends Error {
  readonly code: YtErrorCode;
  /** Raw IFrame API error number, when the error came from the player. */
  readonly ytCode?: number;
  constructor(code: YtErrorCode, message: string, ytCode?: number) {
    super(message);
    this.name = 'YtError';
    this.code = code;
    this.ytCode = ytCode;
  }
}

export function ytErrorFromCode(n: number): YtError {
  switch (n) {
    case 2:
      return new YtError('invalid-id', 'YouTube rejected the video id.', n);
    case 5:
      return new YtError('html5', 'This video cannot be played in the HTML5 player.', n);
    case 100:
      return new YtError('not-found', 'Video not found (removed or private).', n);
    case 101:
    case 150:
      return new YtError('embed-blocked', 'The owner of this video does not allow it to be played in other sites.', n);
    case 153:
      return new YtError('embed-blocked', 'YouTube refused the embed (missing referrer).', n);
    default:
      return new YtError('unknown', `YouTube player error ${n}.`, n);
  }
}

/** The player surface the app uses (an interface so tests and the scan can use fakes). */
export interface YtPlayer {
  readonly videoId: string;
  /** Song time in seconds (the IFrame API extrapolates between updates from the iframe). */
  getCurrentTime(): number;
  getPlayerState(): number;
  setPlaybackRate(rate: number): void;
  getPlaybackRate(): number;
  getAvailablePlaybackRates(): number[];
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  /** 0..100 */
  setVolume(volume: number): void;
  getDuration(): number;
  getVideoTitle(): string;
  /** Subscribe; returns an unsubscribe function. */
  onStateChange(cb: (state: number) => void): () => void;
  onPlaybackRateChange(cb: (rate: number) => void): () => void;
  onError(cb: (err: YtError) => void): () => void;
  destroy(): void;
}

let apiPromise: Promise<YT> | null = null;

/** Load the IFrame Player API once. Rejects with `YtError('api-load-failed' | 'timeout')`. */
export function loadYouTubeApi(options: { timeoutMs?: number } = {}): Promise<YT> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new YtError('api-load-failed', 'The YouTube player needs a browser.'));
  }
  const ready = window.YT;
  if (ready && typeof ready.Player === 'function') return Promise.resolve(ready);
  if (apiPromise) return apiPromise;

  const timeoutMs = options.timeoutMs ?? 20000;
  apiPromise = new Promise<YT>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const yt = window.YT;
      if (!err && yt && typeof yt.Player === 'function') resolve(yt);
      else reject(err ?? new YtError('api-load-failed', 'The YouTube player API did not initialise.'));
    };
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        prev?.();
      } finally {
        finish(null);
      }
    };
    const timer = setTimeout(
      () => finish(new YtError('timeout', 'Timed out loading the YouTube player. Check your connection or content blockers.')),
      timeoutMs,
    );
    let script = document.querySelector<HTMLScriptElement>(`script[src="${YT_API_SRC}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = YT_API_SRC;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('error', () => {
      script?.remove();
      finish(new YtError('api-load-failed', 'Could not load the YouTube player (blocked or offline?).'));
    });
  }).catch((err: unknown) => {
    apiPromise = null;
    throw err;
  });
  return apiPromise;
}

export interface CreatePlayerOptions {
  /** Show YouTube's controls. Default false (game mode); consider true for the scan screen. */
  controls?: boolean;
  /** Disable the iframe's keyboard shortcuts (they can change speed/seek). Default true. */
  disableKeyboard?: boolean;
  /** Start position in seconds. */
  start?: number;
  /** Reject if the player is not ready within this time. Default 20000 ms. */
  readyTimeoutMs?: number;
  /** Override the API loader (tests). */
  loadApi?: () => Promise<YT>;
}

/** Build the embed URL for `videoId` (no network access here). */
export function embedUrl(videoId: string, opts: Pick<CreatePlayerOptions, 'controls' | 'disableKeyboard' | 'start'> = {}): string {
  const params = new URLSearchParams({
    enablejsapi: '1',
    playsinline: '1',
    controls: opts.controls ? '1' : '0',
    disablekb: opts.disableKeyboard === false ? '0' : '1',
    rel: '0',
    modestbranding: '1',
    iv_load_policy: '3',
    origin: typeof location !== 'undefined' ? location.origin : '',
  });
  if (opts.start && opts.start > 0) params.set('start', String(Math.floor(opts.start)));
  return `${YT_EMBED_HOST}/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

/**
 * Create a player for `videoId` inside `el` (the iframe fills `el`). Resolves when the player
 * fires `onReady`; rejects with a `YtError` on API load failure, a player error before ready, or
 * timeout.
 */
export async function createPlayer(el: HTMLElement, videoId: string, opts: CreatePlayerOptions = {}): Promise<YtPlayer> {
  if (!isValidVideoId(videoId)) throw new YtError('invalid-id', `Not a YouTube video id: ${videoId}`);
  const yt = await (opts.loadApi ?? loadYouTubeApi)();

  const iframe = document.createElement('iframe');
  iframe.src = embedUrl(videoId, opts);
  iframe.title = 'YouTube video player';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.setAttribute('allowfullscreen', '');
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.border = '0';
  el.appendChild(iframe);

  const stateCbs = new Set<(s: number) => void>();
  const rateCbs = new Set<(r: number) => void>();
  const errorCbs = new Set<(e: YtError) => void>();

  return new Promise<YtPlayer>((resolve, reject) => {
    let ready = false;
    let raw: YTRawPlayer | null = null;
    const fail = (err: YtError) => {
      clearTimeout(timer);
      try {
        raw?.destroy();
      } catch {
        // already gone
      }
      iframe.remove();
      reject(err);
    };
    const timer = setTimeout(
      () => fail(new YtError('timeout', 'The YouTube player took too long to start.')),
      opts.readyTimeoutMs ?? 20000,
    );

    raw = new yt.Player(iframe, {
      events: {
        onReady: (e) => {
          ready = true;
          clearTimeout(timer);
          resolve(wrap(e.target, videoId, iframe, stateCbs, rateCbs, errorCbs));
        },
        onStateChange: (e) => stateCbs.forEach((cb) => cb(e.data)),
        onPlaybackRateChange: (e) => rateCbs.forEach((cb) => cb(e.data)),
        onError: (e) => {
          const err = ytErrorFromCode(e.data);
          if (!ready) fail(err);
          else errorCbs.forEach((cb) => cb(err));
        },
      },
    });
  });
}

function wrap(
  raw: YTRawPlayer,
  videoId: string,
  iframe: HTMLIFrameElement,
  stateCbs: Set<(s: number) => void>,
  rateCbs: Set<(r: number) => void>,
  errorCbs: Set<(e: YtError) => void>,
): YtPlayer {
  let destroyed = false;
  const num = (f: () => number, fallback: number): number => {
    if (destroyed) return fallback;
    try {
      const v = f();
      return Number.isFinite(v) ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const call = (f: () => void): void => {
    if (destroyed) return;
    try {
      f();
    } catch {
      // The iframe may be gone (navigation, removal); commands are best effort.
    }
  };
  const sub = <T>(set: Set<T>, cb: T): (() => void) => {
    set.add(cb);
    return () => set.delete(cb);
  };
  return {
    videoId,
    getCurrentTime: () => num(() => raw.getCurrentTime(), 0),
    getPlayerState: () => num(() => raw.getPlayerState(), YT_STATE.UNSTARTED),
    setPlaybackRate: (r) => call(() => raw.setPlaybackRate(r)),
    getPlaybackRate: () => num(() => raw.getPlaybackRate(), 1),
    getAvailablePlaybackRates: () => {
      if (destroyed) return [1];
      try {
        const rates = raw.getAvailablePlaybackRates();
        return Array.isArray(rates) && rates.length ? rates.slice() : [1];
      } catch {
        return [1];
      }
    },
    playVideo: () => call(() => raw.playVideo()),
    pauseVideo: () => call(() => raw.pauseVideo()),
    seekTo: (t) => call(() => raw.seekTo(Math.max(0, t), true)),
    mute: () => call(() => raw.mute()),
    unMute: () => call(() => raw.unMute()),
    isMuted: () => {
      try {
        return !destroyed && raw.isMuted();
      } catch {
        return false;
      }
    },
    setVolume: (v) => call(() => raw.setVolume(Math.max(0, Math.min(100, v)))),
    getDuration: () => num(() => raw.getDuration(), 0),
    getVideoTitle: () => {
      try {
        return (!destroyed && raw.getVideoData?.().title) || '';
      } catch {
        return '';
      }
    },
    onStateChange: (cb) => sub(stateCbs, cb),
    onPlaybackRateChange: (cb) => sub(rateCbs, cb),
    onError: (cb) => sub(errorCbs, cb),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stateCbs.clear();
      rateCbs.clear();
      errorCbs.clear();
      try {
        raw.destroy();
      } catch {
        // ignore
      }
      iframe.remove();
    },
  };
}
