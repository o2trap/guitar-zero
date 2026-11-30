/** Builds the YouTube transport for play mode: embed (no controls) + VideoClock. */
import { yt } from '../youtube/ytBridge';
import { YouTubeTransport, type VideoPlayerLike } from './transport';

const LOAD_TIMEOUT_MS = 20000;

export class YouTubeLoadError extends Error {}

/**
 * Create the player inside `host` (in a child element we own, so React never
 * sees the iframe swap) and wrap it. The returned transport owns the player:
 * `dispose()` destroys it.
 */
export async function openYouTubeTransport(host: HTMLElement, videoId: string, duration: number, volume: number): Promise<YouTubeTransport> {
  const el = document.createElement('div');
  el.className = 'gz-play__video-el';
  host.appendChild(el);
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new YouTubeLoadError("YouTube didn't load. Check your connection (or content blocker) and try again.")), LOAD_TIMEOUT_MS);
  });
  try {
    const player = await Promise.race([yt().createPlayer(el, videoId, { controls: false }), timeout]);
    const p = player as unknown as VideoPlayerLike;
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
