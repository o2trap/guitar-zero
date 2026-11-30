import { describe, expect, it } from 'vitest';
import { artFromId, hashString, initials } from './art';
import { formatBytes, formatPercent, formatScore, formatTime, signed, titleFromFileName } from './format';

describe('generated art', () => {
  it('is deterministic and varies by id', () => {
    expect(artFromId('abc')).toEqual(artFromId('abc'));
    expect(artFromId('abc').background).not.toBe(artFromId('abd').background);
    expect(hashString('')).toBe(0x811c9dc5);
  });
  it('produces valid hues', () => {
    for (const id of ['a', 'b', 'deadbeef', 'yt:xyz']) {
      const a = artFromId(id);
      expect(a.hueA).toBeGreaterThanOrEqual(0);
      expect(a.hueA).toBeLessThan(360);
      expect(a.hueB).toBeLessThan(360);
    }
  });
  it('makes initials', () => {
    expect(initials('hello world again')).toBe('HW');
    expect(initials('  ')).toBe('?');
    expect(initials('über')).toBe('Ü');
  });
});

describe('format', () => {
  it('formats numbers', () => {
    expect(formatScore(1234567.4)).toBe('1,234,567');
    expect(formatPercent(0.9234)).toBe('92.3%');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
    expect(formatTime(125.9)).toBe('2:05');
    expect(signed(5)).toBe('+5');
    expect(signed(-5)).toBe('-5');
  });
  it('derives titles from file names', () => {
    expect(titleFromFileName('02 - My_Song.mp3')).toBe('02 - My Song');
    expect(titleFromFileName('.mp3')).toBe('Untitled');
  });
});
