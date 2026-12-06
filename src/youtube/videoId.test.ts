import { describe, expect, it } from 'vitest';
import { isValidVideoId, parseVideoId } from './videoId';

const ID = 'dQw4w9WgXcQ';

describe('parseVideoId', () => {
  it.each([
    [ID],
    [`  ${ID}  `],
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?v=${ID}&t=42s`],
    [`https://www.youtube.com/watch?feature=share&v=${ID}&list=PL123`],
    [`http://www.youtube.com/watch?v=${ID}`],
    [`www.youtube.com/watch?v=${ID}`],
    [`youtube.com/watch?v=${ID}`],
    [`https://m.youtube.com/watch?v=${ID}`],
    [`https://music.youtube.com/watch?v=${ID}&si=abc`],
    [`https://youtu.be/${ID}`],
    [`https://youtu.be/${ID}?si=xyz&t=10`],
    [`youtu.be/${ID}`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://youtube.com/shorts/${ID}?feature=share`],
    [`https://www.youtube.com/embed/${ID}?autoplay=1`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`https://www.youtube.com/v/${ID}`],
    [`https://www.youtube.com/live/${ID}?si=1`],
    [`https://www.youtube.com/?v=${ID}`],
    [`HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`],
    [`https://www.youtube.com/attribution_link?a=x&u=%2Fwatch%3Fv%3D${ID}%26feature%3Dshare`],
  ])('accepts %s', (input) => {
    expect(parseVideoId(input)).toBe(ID);
  });

  it.each([
    [''],
    ['   '],
    ['hello world'],
    ['dQw4w9WgXc'], // 10 chars
    ['dQw4w9WgXcQQ'], // 12 chars
    ['dQw4w9WgX!Q'],
    [`https://vimeo.com/${ID}`],
    [`https://notyoutube.com/watch?v=${ID}`],
    [`https://youtube.com.evil.example/watch?v=${ID}`],
    [`https://www.youtube.com/watch?v=short`],
    ['https://www.youtube.com/playlist?list=PL590L5WQmH8fJ54F369BLDSqIwcs-TCfs'],
    ['https://www.youtube.com/@somechannel'],
    ['https://www.youtube.com/channel/UC38IQsAvIsxxjztdMZQtwHA'],
    ['https://youtu.be/'],
    [`javascript:alert(1)//${ID}`],
    [`ftp://youtube.com/watch?v=${ID}`],
  ])('rejects %s', (input) => {
    expect(parseVideoId(input)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(parseVideoId(undefined as unknown as string)).toBeNull();
    expect(parseVideoId(42 as unknown as string)).toBeNull();
  });

  it('isValidVideoId', () => {
    expect(isValidVideoId(ID)).toBe(true);
    expect(isValidVideoId('a-b_c-d_e-f')).toBe(true);
    expect(isValidVideoId('abc')).toBe(false);
  });
});
