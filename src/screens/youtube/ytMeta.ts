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

export type CaptureErrorCode = 'denied' | 'no-audio' | 'wrong-surface' | 'unsupported';

/** `CaptureError.code` (duck-typed so a mock or a wrapped error still works). */
export function captureErrorCode(err: unknown): CaptureErrorCode | null {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'denied' || code === 'no-audio' || code === 'wrong-surface' || code === 'unsupported' ? code : null;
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
