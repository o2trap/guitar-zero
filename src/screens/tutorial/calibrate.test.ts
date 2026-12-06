import { describe, expect, it } from 'vitest';
import { beatHits, clickPlan, describeCalibration, inputsInWindow, toLatencySetting } from './calibrate';

describe('calibration helpers', () => {
  it('plans 4 count-in + 16 clicks at 90 bpm', () => {
    const p = clickPlan(10);
    expect(p.countIn).toHaveLength(4);
    expect(p.beats).toHaveLength(16);
    expect(p.period).toBeCloseTo(60 / 90);
    expect(p.beats[0]).toBeCloseTo(10 + 4 * (60 / 90));
    expect(p.beats[7] - p.beats[0]).toBeCloseTo(7 * (60 / 90));
  });

  it('keeps only inputs that can belong to the scored beats', () => {
    const p = clickPlan(0);
    const inputs = [p.countIn[3] + 0.05, p.beats[0] - 0.1, p.beats[3] + 0.06, p.beats[15] + 0.4, p.beats[15] + 2];
    expect(inputsInWindow(inputs, p)).toEqual([p.beats[0] - 0.1, p.beats[3] + 0.06, p.beats[15] + 0.4]);
  });

  it('scores each beat by its nearest input (ms, signed) or null', () => {
    const beats = [1, 2, 3];
    expect(beatHits(beats, [1.03, 2.9, 2.95], 1)).toEqual([30, null, -50]);
  });

  it('turns a late measurement into a negative offset (the setting is ADDED to input times), clamped', () => {
    expect(toLatencySetting(62.4)).toEqual({ latencyOffsetMs: -62, clamped: false });
    expect(toLatencySetting(-20)).toEqual({ latencyOffsetMs: 20, clamped: false });
    expect(toLatencySetting(0.2)).toEqual({ latencyOffsetMs: 0, clamped: false });
    expect(toLatencySetting(320)).toEqual({ latencyOffsetMs: -200, clamped: true });
  });

  it('describes the outcome', () => {
    expect(describeCalibration({ offsetMs: 0, jitterMs: 0, ok: false })).toMatch(/try again/i);
    expect(describeCalibration({ offsetMs: 50, jitterMs: 8, ok: true })).toMatch(/locked in/i);
    expect(describeCalibration({ offsetMs: 260, jitterMs: 8, ok: true })).toMatch(/wired headphones/i);
  });
});
