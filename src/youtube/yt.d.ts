/**
 * Minimal typings for the parts of the YouTube IFrame Player API we use
 * (https://developers.google.com/youtube/iframe_api_reference). Hand-written so we need no
 * @types dependency. `getVideoData` is undocumented but long-standing; treat it as optional.
 */

export interface YTPlayerVars {
  autoplay?: 0 | 1;
  controls?: 0 | 1;
  disablekb?: 0 | 1;
  enablejsapi?: 0 | 1;
  fs?: 0 | 1;
  iv_load_policy?: 1 | 3;
  modestbranding?: 0 | 1;
  origin?: string;
  playsinline?: 0 | 1;
  rel?: 0 | 1;
  start?: number;
}

export interface YTEvent<T = unknown> {
  target: YTRawPlayer;
  data: T;
}

export interface YTPlayerOptions {
  host?: string;
  videoId?: string;
  width?: number | string;
  height?: number | string;
  playerVars?: YTPlayerVars;
  events?: {
    onReady?: (e: YTEvent<undefined>) => void;
    onStateChange?: (e: YTEvent<number>) => void;
    onPlaybackRateChange?: (e: YTEvent<number>) => void;
    onError?: (e: YTEvent<number>) => void;
  };
}

/** The raw player object created by `new YT.Player(...)`. */
export interface YTRawPlayer {
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  setVolume(volume: number): void;
  getVolume(): number;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setPlaybackRate(rate: number): void;
  getPlaybackRate(): number;
  getAvailablePlaybackRates(): number[];
  getVideoLoadedFraction(): number;
  getVideoData?(): { video_id?: string; title?: string; author?: string };
  getIframe(): HTMLIFrameElement;
  destroy(): void;
}

/** The global `YT` namespace object installed by https://www.youtube.com/iframe_api. */
export interface YT {
  Player: new (el: HTMLElement | string, options: YTPlayerOptions) => YTRawPlayer;
  PlayerState: {
    UNSTARTED: -1;
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
    BUFFERING: 3;
    CUED: 5;
  };
}

declare global {
  interface Window {
    YT?: YT;
    onYouTubeIframeAPIReady?: () => void;
  }
}
