/** Pure YouTube helpers for the UI (no `src/youtube` imports, safe in tests). */

export const YT_SONG_PREFIX = 'yt:';

export function youTubeSongId(videoId: string): string {
  return YT_SONG_PREFIX + videoId;
}

/** Video id of a YouTube song record, or null for file songs. */
export function videoIdOfSong(song: { id: string; source: string }): string | null {
  return song.source === 'youtube' && song.id.startsWith(YT_SONG_PREFIX) ? song.id.slice(YT_SONG_PREFIX.length) || null : null;
}

/** Thumbnail URL — used only as an <img src>; never fetched or stored by us. */
export function thumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}

export type CaptureErrorCode = 'denied' | 'no-audio' | 'wrong-surface' | 'unsupported' | 'ended' | 'failed';
export type ScanErrorCode = 'no-duration' | 'too-long' | 'no-audio' | 'silent' | 'stalled' | 'recorder-failed';
export type YtErrorCode = 'invalid-id' | 'html5' | 'not-found' | 'embed-blocked' | 'api-load-failed' | 'timeout' | 'unknown';

const CAPTURE_CODES: readonly string[] = ['denied', 'no-audio', 'wrong-surface', 'unsupported', 'ended', 'failed'];
const SCAN_CODES: readonly string[] = ['no-duration', 'too-long', 'no-audio', 'silent', 'stalled', 'recorder-failed'];
const YT_CODES: readonly string[] = ['invalid-id', 'html5', 'not-found', 'embed-blocked', 'api-load-failed', 'timeout', 'unknown'];

function nameAndCode(err: unknown): { name: string; code: string } {
  const e = err as { name?: unknown; code?: unknown } | null;
  return { name: typeof e?.name === 'string' ? e.name : '', code: typeof e?.code === 'string' ? e.code : '' };
}

/**
 * `CaptureError.code` (duck-typed so a mock or a wrapped error still works).
 * ScanError / YtError share some code names ('no-audio'), so those are excluded by `name`.
 */
export function captureErrorCode(err: unknown): CaptureErrorCode | null {
  const { name, code } = nameAndCode(err);
  if (name === 'ScanError' || name === 'YtError') return null;
  return CAPTURE_CODES.includes(code) ? (code as CaptureErrorCode) : null;
}

export function scanErrorCode(err: unknown): ScanErrorCode | null {
  const { name, code } = nameAndCode(err);
  return name === 'ScanError' && SCAN_CODES.includes(code) ? (code as ScanErrorCode) : null;
}

export function ytErrorCode(err: unknown): YtErrorCode | null {
  const { name, code } = nameAndCode(err);
  return name === 'YtError' && YT_CODES.includes(code) ? (code as YtErrorCode) : null;
}

export const YT_ERROR_TEXT: Record<YtErrorCode, string> = {
  'invalid-id': "That isn't a valid YouTube video link.",
  html5: "This video can't play in the embedded player — try another video.",
  'not-found': "This video wasn't found — it may have been removed or made private.",
  'embed-blocked': "This video's owner doesn't allow embedding — try another video.",
  'api-load-failed': "Couldn't load YouTube. Check your connection or content blocker, then try again.",
  timeout: 'YouTube took too long to load. Check your connection and try again.',
  unknown: 'YouTube reported a problem with this video. Try again or pick another video.',
};

export const SCAN_ERROR_TEXT: Record<ScanErrorCode, string> = {
  'no-duration': "YouTube didn't say how long this video is (live streams can't be scanned).",
  'too-long': 'This video is too long for a quick scan (the limit is 20 minutes).',
  'no-audio': 'No sound reached the scan. Share the tab again with “Also share tab audio” switched on.',
  silent: 'The captured audio was silent. Share the tab again with “Also share tab audio” switched on, and check the video isn\'t muted.',
  stalled: 'The video stopped making progress for too long (ads or buffering). Try again.',
  'recorder-failed': "The audio recorder couldn't start. Reload the page and try again.",
};

const CAPTURE_ERROR_TEXT: Record<CaptureErrorCode, string> = {
  denied: 'Tab sharing was cancelled or blocked.',
  'no-audio': 'The tab was shared without its audio.',
  'wrong-surface': 'A window or screen was shared instead of this tab.',
  unsupported: "This browser can't share a tab's audio.",
  ended: 'Tab sharing stopped.',
  failed: "Tab capture couldn't start.",
};

/** A friendly sentence for any error from the YouTube core (player, capture, scan). */
export function friendlyYouTubeError(err: unknown, fallback: string): string {
  const yt = ytErrorCode(err);
  if (yt) return YT_ERROR_TEXT[yt];
  const scan = scanErrorCode(err);
  if (scan) return SCAN_ERROR_TEXT[scan];
  const cap = captureErrorCode(err);
  if (cap) return CAPTURE_ERROR_TEXT[cap];
  return err instanceof Error && err.message ? err.message : fallback;
}

const NOISE = /\s*[([](?:official\s*(?:music\s*|lyric\s*|hd\s*|4k\s*)?(?:video|audio|visualizer|clip)|lyrics?(?:\s*video)?|audio|hd|hq|4k|remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?|music\s*video|mv|visuali[sz]er)[)\]]/gi;

/**
 * "Artist - Song (Official Video)" → { artist: "Artist", title: "Song" }.
 * Best effort: titles without a " - " stay whole.
 */
export function splitVideoTitle(raw: string): { title: string; artist?: string } {
  const clean = raw.replace(NOISE, '').replace(/\s+/g, ' ').trim();
  if (!clean) return { title: raw.trim() || 'YouTube video' };
  const m = /^(.+?)\s+[-–—|]\s+(.+)$/.exec(clean);
  if (!m) return { title: clean };
  const artist = m[1].trim();
  const title = m[2].trim();
  if (!artist || !title) return { title: clean };
  return { title, artist };
}

/** Seconds left in a 2x quick scan: remaining song time / 2. */
export function scanEtaSeconds(songTime: number, duration: number, rate = 2): number | null {
  if (!(duration > 0) || !Number.isFinite(songTime)) return null;
  return Math.max(0, duration - Math.max(0, songTime)) / rate;
}

/** "about 1 min 20 s" style for ETAs. */
export function formatEta(seconds: number | null): string {
  if (seconds === null) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}
