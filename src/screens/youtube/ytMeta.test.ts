import { describe, expect, it } from 'vitest';
import { SCAN_ERROR_TEXT, YT_ERROR_TEXT, captureErrorCode, friendlyYouTubeError, scanErrorCode, ytErrorCode, formatEta, scanEtaSeconds, splitVideoTitle, thumbnailUrl, videoIdOfSong, youTubeSongId } from './ytMeta';

describe('song ids', () => {
  it('round-trips yt:<id>', () => {
    const id = youTubeSongId('dQw4w9WgXcQ');
    expect(id).toBe('yt:dQw4w9WgXcQ');
    expect(videoIdOfSong({ id, source: 'youtube' })).toBe('dQw4w9WgXcQ');
  });

  it('ignores file songs and malformed ids', () => {
    expect(videoIdOfSong({ id: 'abc123', source: 'file' })).toBeNull();
    expect(videoIdOfSong({ id: 'yt:', source: 'youtube' })).toBeNull();
    expect(videoIdOfSong({ id: 'yt:x', source: 'file' })).toBeNull();
  });

  it('builds the i.ytimg.com thumbnail URL', () => {
    expect(thumbnailUrl('dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  });
});

describe('captureErrorCode', () => {
  it('reads the code of CaptureError-like errors', () => {
    expect(captureErrorCode(Object.assign(new Error('x'), { code: 'no-audio' }))).toBe('no-audio');
    expect(captureErrorCode({ code: 'wrong-surface' })).toBe('wrong-surface');
    expect(captureErrorCode({ code: 'failed' })).toBe('failed');
    expect(captureErrorCode({ name: 'CaptureError', code: 'ended' })).toBe('ended');
    expect(captureErrorCode({ name: 'ScanError', code: 'no-audio' })).toBeNull();
    expect(captureErrorCode({ code: 'bogus' })).toBeNull();
    expect(captureErrorCode(new Error('plain'))).toBeNull();
    expect(captureErrorCode(null)).toBeNull();
  });
});

describe('friendly errors', () => {
  const err = (name: string, code: string) => Object.assign(new Error('raw'), { name, code });

  it('maps YtError codes', () => {
    expect(ytErrorCode(err('YtError', 'embed-blocked'))).toBe('embed-blocked');
    expect(friendlyYouTubeError(err('YtError', 'embed-blocked'), 'x')).toBe("This video's owner doesn't allow embedding — try another video.");
    expect(friendlyYouTubeError(err('YtError', 'not-found'), 'x')).toMatch(/removed or made private/);
  });

  it('maps ScanError codes, distinct from capture codes with the same name', () => {
    expect(scanErrorCode(err('ScanError', 'no-audio'))).toBe('no-audio');
    expect(friendlyYouTubeError(err('ScanError', 'silent'), 'x')).toMatch(/silent/);
    expect(friendlyYouTubeError(err('ScanError', 'too-long'), 'x')).toMatch(/20 minutes/);
    expect(scanErrorCode(err('CaptureError', 'no-audio'))).toBeNull();
  });

  it('has a non-empty message for every ScanError and YtError code', () => {
    const scan = ['no-duration', 'too-long', 'no-audio', 'silent', 'stalled', 'recorder-failed'] as const;
    const ytc = ['invalid-id', 'html5', 'not-found', 'embed-blocked', 'api-load-failed', 'timeout', 'unknown'] as const;
    for (const c of scan) {
      expect(SCAN_ERROR_TEXT[c].length).toBeGreaterThan(10);
      expect(friendlyYouTubeError(err('ScanError', c), '')).toBe(SCAN_ERROR_TEXT[c]);
    }
    for (const c of ytc) {
      expect(YT_ERROR_TEXT[c].length).toBeGreaterThan(10);
      expect(friendlyYouTubeError(err('YtError', c), '')).toBe(YT_ERROR_TEXT[c]);
    }
    expect(SCAN_ERROR_TEXT['no-audio']).toMatch(/Also share tab audio/);
    expect(SCAN_ERROR_TEXT.silent).toMatch(/Also share tab audio/);
  });

  it('falls back to the message, then the fallback', () => {
    expect(friendlyYouTubeError(new Error('boom'), 'x')).toBe('boom');
    expect(friendlyYouTubeError(null, 'fallback')).toBe('fallback');
  });
});

describe('splitVideoTitle', () => {
  it('splits "Artist - Title" and drops video noise', () => {
    expect(splitVideoTitle('Rick Astley - Never Gonna Give You Up (Official Music Video)')).toEqual({
      artist: 'Rick Astley',
      title: 'Never Gonna Give You Up',
    });
    expect(splitVideoTitle('Band – Song [Official Audio] (Lyrics)')).toEqual({ artist: 'Band', title: 'Song' });
    expect(splitVideoTitle('Queen - Bohemian Rhapsody (Remastered 2011)')).toEqual({ artist: 'Queen', title: 'Bohemian Rhapsody' });
  });

  it('keeps titles without a separator whole', () => {
    expect(splitVideoTitle('Wonderwall (Official Video)')).toEqual({ title: 'Wonderwall' });
    expect(splitVideoTitle('Live at Wembley (Part 2)')).toEqual({ title: 'Live at Wembley (Part 2)' });
    expect(splitVideoTitle('   ')).toEqual({ title: 'YouTube video' });
  });
});

describe('scan ETA', () => {
  it('is remaining song time / 2', () => {
    expect(scanEtaSeconds(60, 180)).toBe(60);
    expect(scanEtaSeconds(0, 200)).toBe(100);
    expect(scanEtaSeconds(250, 200)).toBe(0);
    expect(scanEtaSeconds(10, 0)).toBeNull();
  });

  it('formats', () => {
    expect(formatEta(42.4)).toBe('42 s');
    expect(formatEta(80)).toBe('1 min 20 s');
    expect(formatEta(120)).toBe('2 min');
    expect(formatEta(null)).toBe('—');
  });
});
