/** Builds the YouTube transport for play mode: embed (no controls) + VideoClock. */
import { friendlyYouTubeError, yt } from '../youtube/ytBridge';
import { YouTubeTransport, type VideoPlayerLike } from './transport';

const LOAD_TIMEOUT_MS = 20000;

export class YouTubeLoadError extends Error {}

const LOAD_FALLBACK = "YouTube didn't load. Check your connection (or content blocker) and try again.";

/**
 * Create the player inside `host` (in a child element we own, so React never
 * sees the iframe swap) and wrap it. The returned transport owns the player:
 * `dispose()` destroys it.
 */
export async function openYouTubeTransport(
  host: HTMLElement,
  videoId: string,
  duration: number,
  volume: number,
  /** Player errors after it's ready (video removed, embedding blocked…), as a friendly sentence. */
  onPlayerError: (message: string) => void,
): Promise<YouTubeTransport> {
  const el = document.createElement('div');
  el.className = 'gz-play__video-el';
  host.appendChild(el);
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new YouTubeLoadError(LOAD_FALLBACK)), LOAD_TIMEOUT_MS);
  });
  try {
    let player;
    try {
      player = await Promise.race([yt().createPlayer(el, videoId, { controls: false }), timeout]);
    } catch (err) {
      throw new YouTubeLoadError(friendlyYouTubeError(err, LOAD_FALLBACK));
    }
    const p = player as unknown as VideoPlayerLike;
    // Unsubscribed implicitly: destroy() (via the transport) clears the player's listeners.
    p.onError?.((err) => onPlayerError(friendlyYouTubeError(err, 'YouTube stopped playing this video.')));
    p.pauseVideo();
    p.setPlaybackRate(1);
    p.unMute?.();
    const t = new YouTubeTransport(p, yt().createVideoClock(player), duration);
    t.setVolume(volume);
    return t;
  } finally {
    window.clearTimeout(timer);
  }
}
