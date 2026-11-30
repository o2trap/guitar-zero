/**
 * Extract a YouTube video id from whatever the user pastes: a full URL (watch, youtu.be, shorts,
 * embed, live, music.youtube, m.youtube, youtube-nocookie), a URL without a scheme, or a bare
 * 11-character id. Returns null for anything else (other hosts, playlists without a video,
 * channel pages, malformed ids).
 */

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Hosts whose `/watch?v=`, `/shorts/<id>`, `/embed/<id>`, ... paths carry a video id. */
const YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'gaming.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
/** Path prefixes followed by the id: /shorts/<id>, /embed/<id>, /v/<id>, /e/<id>, /live/<id>. */
const PATH_PREFIXES = new Set(['shorts', 'embed', 'v', 'e', 'live']);

export function isValidVideoId(id: string): boolean {
  return ID_RE.test(id);
}

export function parseVideoId(input: string): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text) return null;
  if (ID_RE.test(text)) return text;

  const url = toUrl(text);
  if (!url) return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (SHORT_HOSTS.has(host)) return checked(parts[0]);
  if (!YT_HOSTS.has(host)) return null;

  if (parts[0] === 'watch' || parts.length === 0) return checked(url.searchParams.get('v'));
  if (PATH_PREFIXES.has(parts[0])) return checked(parts[1]);
  // https://www.youtube.com/attribution_link?u=/watch%3Fv%3D<id>%26feature%3Dshare
  if (parts[0] === 'attribution_link') {
    const u = url.searchParams.get('u');
    if (u && u.startsWith('/')) return parseVideoId(`https://${host}${u}`);
  }
  return null;
}

function checked(id: string | null | undefined): string | null {
  return id && ID_RE.test(id) ? id : null;
}

function toUrl(text: string): URL | null {
  if (/\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text.replace(/^\/\//, '')}`;
  try {
    return new URL(withScheme);
  } catch {
    return null;
  }
}
