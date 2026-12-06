/**
 * The ONLY place the UI touches `src/youtube/**` (stage 2 core). If a
 * signature there changes, fix it here. Screens call `yt()` so a dev-only mock
 * (`?mock-youtube`, see devMock.ts) can stand in for the real thing.
 *
 * Rule (CONTRACTS.md): never download or fetch YouTube audio. Audio only ever
 * comes from capturing OUR OWN tab, with the user's permission.
 */
import type { Chart } from '../../types';
import { startTabCapture, type TabCapture } from '../../youtube/capture';
import { runQuickScan, type QuickScanOptions, type ScanProgress } from '../../youtube/quickScan';
import { getTabCaptureSupport } from '../../youtube/support';
import { VideoClock } from '../../youtube/videoClock';
import { parseVideoId } from '../../youtube/videoId';
import { createPlayer, type YtPlayer } from '../../youtube/ytApi';
import { withStallDetection, type VideoClockLike } from '../play/transport';

export type Player = YtPlayer;
export type Capture = TabCapture;
export type { ScanProgress };
export type ScanPhase = ScanProgress['phase'];
/** What the full scan (stage 4) passes: `targetRate: 1` and a hook receiving the captured audio + time map. */
export type ScanOptions = Pick<QuickScanOptions, 'targetRate' | 'onCaptured'>;

export interface PlayerOptions {
  /** Show YouTube's own controls (preview) or not (scan / play, where we drive it). */
  controls: boolean;
}

export interface YouTubeDeps {
  parseVideoId(input: string): string | null;
  getTabCaptureSupport(): { supported: boolean; reason?: string; suppressLocalAudio?: boolean };
  createPlayer(el: HTMLElement, videoId: string, opts: PlayerOptions): Promise<Player>;
  /** Must be called synchronously inside a click / key handler (user activation). */
  startTabCapture(): Promise<Capture>;
  /** Quick scan (2x). With `options.targetRate: 1` it is the capture half of the full scan. */
  runQuickScan(player: Player, capture: Capture, onProgress: (p: ScanProgress) => void, signal?: AbortSignal, options?: ScanOptions): Promise<Chart>;
  createVideoClock(player: Player): VideoClockLike;
}

const real: YouTubeDeps = {
  parseVideoId,
  getTabCaptureSupport,
  createPlayer: (el, id, o) => createPlayer(el, id, { controls: o.controls }),
  startTabCapture,
  runQuickScan,
  // VideoClock smooths the time; the stall flag (ads / buffering) comes from our detector.
  createVideoClock: (p) => withStallDetection(new VideoClock(p), p),
};

let deps: YouTubeDeps = real;

export function yt(): YouTubeDeps {
  return deps;
}

/** Dev/test only: swap in fakes. Production code never calls this. */
export function setYouTubeDeps(over: Partial<YouTubeDeps>): void {
  deps = { ...real, ...over };
}

export { captureErrorCode, friendlyYouTubeError, type CaptureErrorCode } from './ytMeta';
