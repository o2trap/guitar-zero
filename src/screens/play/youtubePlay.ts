/**
 * Builds the YouTube transports for play mode:
 *  - `openYouTubeTransport`: embed (no controls) with its own sound + VideoClock;
 *  - `openSyncedYouTubeTransport` (stage 4): MUTED embed as the picture, our backing track
 *    (guitar removed) as the sound and master clock — see SyncedVideoTransport.
 */
import type { PlayTrack } from '../../types';
import { friendlyYouTubeError, yt } from '../youtube/ytBridge';
import { mediaTransportForBlob, SyncedVideoTransport, type SyncedPlayerLike } from './mediaTransport';
import { YouTubeTransport, type VideoPlayerLike } from './transport';

const LOAD_TIMEOUT_MS = 20000;

export class YouTubeLoadError extends Error {}

const LOAD_FALLBACK = "YouTube didn't load. Check your connection (or content blocker) and try again.";

/** Create the player inside a child of `host` (React never sees the iframe swap). */
async function openPlayer(host: HTMLElement, videoId: string, onPlayerError: (message: string) => void) {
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
    return { player, p };
  } finally {
    window.clearTimeout(timer);
  }
}

/** The returned transport owns the player: `dispose()` destroys it. */
export async function openYouTubeTransport(
  host: HTMLElement,
  videoId: string,
  duration: number,
  volume: number,
  /** Player errors after it's ready (video removed, embedding blocked…), as a friendly sentence. */
  onPlayerError: (message: string) => void,
): Promise<YouTubeTransport> {
  const { player, p } = await openPlayer(host, videoId, onPlayerError);
  p.unMute?.();
  const t = new YouTubeTransport(p, yt().createVideoClock(player), duration);
  t.setVolume(volume);
  return t;
}

/**
 * Stage 4: muted video + backing audio. `track` 'original' starts with the embed's own sound
 * (the backing keeps running muted as the clock). The transport owns the player and the audio.
 */
export async function openSyncedYouTubeTransport(
  host: HTMLElement,
  videoId: string,
  duration: number,
  volume: number,
  backing: Blob,
  onPlayerError: (message: string) => void,
  opts: { track?: PlayTrack; latencySec?: () => number } = {},
): Promise<SyncedVideoTransport> {
  const { player, p } = await openPlayer(host, videoId, onPlayerError);
  const sp = p as SyncedPlayerLike;
  sp.mute?.();
  const audio = mediaTransportForBlob(backing, { duration, volume, latencySec: opts.latencySec });
  return new SyncedVideoTransport(sp, audio, {
    videoClock: yt().createVideoClock(player),
    duration,
    volume,
    track: opts.track ?? 'backing',
  });
}
