import { describe, expect, it } from 'vitest';
import { formatRate, practiceRates, snapRate, stepRate } from './rates';

const YT = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

describe('practiceRates', () => {
  it('keeps 0.5–1, sorted, de-duplicated', () => {
    expect(practiceRates(YT)).toEqual([0.5, 0.75, 1]);
    expect(practiceRates([1, 0.5, 0.5, 0.75, NaN])).toEqual([0.5, 0.75, 1]);
    expect(practiceRates([2, 0.25])).toEqual([]);
  });
});

describe('snapRate', () => {
  it('snaps to the nearest available rate', () => {
    expect(snapRate(0.8, YT)).toBe(0.75);
    expect(snapRate(0.9, YT)).toBe(1);
    expect(snapRate(0.55, YT)).toBe(0.5);
    expect(snapRate(1, YT)).toBe(1);
  });

  it('breaks ties towards the slower rate', () => {
    expect(snapRate(0.625, YT)).toBe(0.5);
    expect(snapRate(0.875, YT)).toBe(0.75);
  });

  it('clamps the request to 50–100%', () => {
    expect(snapRate(0.1, YT)).toBe(0.5);
    expect(snapRate(3, YT)).toBe(1);
    expect(snapRate(Number.NaN, YT)).toBe(1);
  });

  it('handles fine-grained rate lists and lists without practice rates', () => {
    const fine = Array.from({ length: 36 }, (_, i) => Math.round((0.25 + i * 0.05) * 100) / 100);
    expect(snapRate(0.85, fine)).toBe(0.85);
    expect(snapRate(0.8, [1])).toBe(1);
    expect(snapRate(0.8, [])).toBe(1);
  });
});

describe('stepRate', () => {
  it('steps 5% when any rate works', () => {
    expect(stepRate(1, -1, null)).toBe(0.95);
    expect(stepRate(0.5, -1, null)).toBe(0.5);
    expect(stepRate(1, 1, null)).toBe(1);
  });

  it('walks the available list', () => {
    expect(stepRate(1, -1, YT)).toBe(0.75);
    expect(stepRate(0.75, -1, YT)).toBe(0.5);
    expect(stepRate(0.5, -1, YT)).toBe(0.5);
    expect(stepRate(0.5, 1, YT)).toBe(0.75);
    expect(stepRate(1, 1, YT)).toBe(1);
  });

  it('never gets stuck between listed rates', () => {
    expect(stepRate(0.8, 1, YT)).toBe(1);
    expect(stepRate(0.8, -1, YT)).toBe(0.75);
  });
});

describe('formatRate', () => {
  it('shows a whole percentage', () => {
    expect(formatRate(0.75)).toBe('75%');
    expect(formatRate(1)).toBe('100%');
  });
});
