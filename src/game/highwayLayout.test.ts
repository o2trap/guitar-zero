import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, lowerBound, makeLayout, placeEvent, placeStrum, speed, sustainLength, visibleRange, zForTime } from './highwayLayout';

const L = makeLayout(); // lookahead 2.5, trackLength 60 → 24 u/s

describe('highwayLayout', () => {
  it('defaults and validation', () => {
    expect(L).toEqual({ ...DEFAULT_LAYOUT });
    expect(makeLayout({ lookahead: 0 }).lookahead).toBe(2.5);
    expect(makeLayout({ lookahead: 4 }).lookahead).toBe(4);
    expect(speed(L)).toBeCloseTo(24);
  });

  it('maps time to z: hit line at 0, lookahead at far end', () => {
    expect(zForTime(10, 10, L)).toBeCloseTo(0);
    expect(zForTime(12.5, 10, L)).toBeCloseTo(-60);
    expect(zForTime(11.25, 10, L)).toBeCloseTo(-30);
    expect(zForTime(9.9, 10, L)).toBeCloseTo(2.4);
  });

  it('sustain length is proportional to duration, minus the gap; short events have none', () => {
    expect(sustainLength(1, L)).toBeCloseTo((1 - 0.08) * 24);
    expect(sustainLength(2, L)).toBeCloseTo((2 - 0.08) * 24);
    expect(sustainLength(0.2, L)).toBe(0);
  });

  it('places an approaching card with a clipped trail', () => {
    const p = placeEvent({ time: 12, duration: 2 }, 10, L);
    expect(p.headZ).toBeCloseTo(-48);
    expect(p.cardVisible).toBe(true);
    expect(p.trailNearZ).toBeCloseTo(-48);
    expect(p.trailFarZ).toBeCloseTo(-60); // clipped at the far end
    expect(p.trailLength).toBeCloseTo(12);
    expect(p.approach).toBeCloseTo(0.2);
  });

  it('hides cards beyond the lookahead', () => {
    const p = placeEvent({ time: 13, duration: 0.1 }, 10, L);
    expect(p.visible).toBe(false);
  });

  it('un-hit cards continue to pastZ; hit cards vanish at the hit line and clip their trail there', () => {
    const missed = placeEvent({ time: 10, duration: 2 }, 10.1, L);
    expect(missed.headZ).toBeCloseTo(2.4);
    expect(missed.cardVisible).toBe(true);
    expect(missed.trailNearZ).toBeCloseTo(2.4);

    const hit = placeEvent({ time: 10, duration: 2 }, 10.1, L, true);
    expect(hit.cardVisible).toBe(false);
    expect(hit.trailNearZ).toBe(0);
    expect(hit.trailLength).toBeCloseTo((2 - 0.08 - 0.1) * 24);
    expect(hit.visible).toBe(true);

    const gone = placeEvent({ time: 10, duration: 0.1 }, 10.5, L);
    expect(gone.visible).toBe(false);
  });

  it('lowerBound / visibleRange', () => {
    const events = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((time) => ({ time }));
    expect(lowerBound(events, 2.5)).toBe(3);
    expect(lowerBound(events, -1)).toBe(0);
    expect(lowerBound(events, 99)).toBe(9);
    // song at 4: past window = 3/24 = 0.125 s; lookahead 2.5 s → times in [3.875, 6.5]
    expect(visibleRange(events, 4, L)).toEqual({ start: 4, end: 7 });
    // long sustains pull the start back
    expect(visibleRange(events, 4, L, 2)).toEqual({ start: 2, end: 7 });
    expect(visibleRange([], 4, L)).toEqual({ start: 0, end: 0 });
  });

  it('places strum markers: visible from the far end to pastZ (hit ones to the hit line)', () => {
    expect(placeStrum(12.5, 10, L)).toMatchObject({ visible: true, z: -60, approach: 0 });
    expect(placeStrum(12.6, 10, L).visible).toBe(false);
    expect(placeStrum(10, 10, L)).toMatchObject({ visible: true, approach: 1 });
    const past = placeStrum(10, 10.1, L);
    expect(past.z).toBeCloseTo(2.4);
    expect(past.visible).toBe(true);
    expect(placeStrum(10, 10.1, L, true).visible).toBe(false);
    expect(placeStrum(10, 10.2, L).visible).toBe(false); // beyond pastZ = 3
  });

  it('8th-note strums at 180 bpm stay ≥ 3.5 world units apart', () => {
    const gap = zForTime(10, 10, L) - zForTime(10 + 60 / 180 / 2, 10, L);
    expect(gap).toBeGreaterThanOrEqual(3.5);
  });
});
