import { describe, expect, it } from 'vitest';
import { ScoreKeeper, ZERO_DURATION, judgeStrum, multiplierFor, windowsFor } from './scoring';

describe('Zero Mode rules (stage 5)', () => {
  const W = windowsFor('advanced');
  const cleanChange = () => judgeStrum(0, W, true, true);
  const wrongChange = () => judgeStrum(0, W, true, false);

  const fill = (sk: ScoreKeeper) => {
    let n = 0;
    while (sk.zeroMeter < 1 && n < 200) {
      sk.register('perfect');
      n++;
    }
    return n;
  };

  it('default length depends on the level', () => {
    expect(new ScoreKeeper(10, 'beginner').zeroDurationEvents).toBe(ZERO_DURATION.beginner);
    expect(new ScoreKeeper(10, 'advanced').zeroDurationEvents).toBe(ZERO_DURATION.advanced);
    expect(new ScoreKeeper(10, 'pro').zeroDurationEvents).toBe(ZERO_DURATION.pro);
    expect(ZERO_DURATION.beginner).toBeLessThan(ZERO_DURATION.pro);
  });

  it('meter gains: Perfect 4 %, Good 2 %, clean change +3 %, +5 % every 10 combo, +5 % every 8 Perfects in a row', () => {
    const sk = new ScoreKeeper(100, 'advanced');
    sk.register('perfect');
    expect(sk.zeroMeter).toBeCloseTo(0.04);
    sk.register('good');
    expect(sk.zeroMeter).toBeCloseTo(0.06);
    sk.register(cleanChange()); // perfect timing + clean change
    expect(sk.zeroMeter).toBeCloseTo(0.06 + 0.04 + 0.03);
    // The Good reset the Perfect streak: it is 1 now (the change strum). 6 more → 7.
    for (let i = 0; i < 6; i++) sk.register('perfect');
    const before = sk.zeroMeter; // Perfect streak 7, combo 9
    sk.register('perfect'); // streak 8 (+5 %) and combo 10 (+5 %)
    expect(sk.zeroMeter).toBeCloseTo(before + 0.04 + 0.05 + 0.05);
  });

  it('Goods fill slower than Perfects (Perfect streaks matter)', () => {
    const p = new ScoreKeeper(500, 'advanced');
    const g = new ScoreKeeper(500, 'advanced');
    const np = fill(p);
    let ng = 0;
    while (g.zeroMeter < 1 && ng < 500) {
      g.register('good');
      ng++;
    }
    expect(np).toBeLessThan(ng);
    expect(np).toBeLessThanOrEqual(20);
  });

  it('miss and wrong-chord change drain 10 %; the meter clamps at 0', () => {
    const sk = new ScoreKeeper(100, 'advanced');
    for (let i = 0; i < 5; i++) sk.register('perfect'); // 0.20
    sk.register(wrongChange());
    // Wrong chord caps the strum at Good (+2 %), the missed change drains 10 %.
    expect(sk.zeroMeter).toBeCloseTo(0.2 + 0.02 - 0.1);
    for (let i = 0; i < 5; i++) sk.register('miss');
    expect(sk.zeroMeter).toBe(0);
  });

  it('cannot activate before full or while active; meter does not fill during Zero Mode', () => {
    const sk = new ScoreKeeper(200, 'pro', { zeroDurationEvents: 5 });
    expect(sk.activateZero()).toBe(false);
    fill(sk);
    expect(sk.activateZero()).toBe(true);
    expect(sk.activateZero()).toBe(false);
    sk.register('perfect');
    expect(sk.zeroMeter).toBeCloseTo(4 / 5);
    sk.register(cleanChange());
    expect(sk.zeroMeter).toBeCloseTo(3 / 5);
  });

  it('doubles strum points and the change bonus, tracks the bonus and activations', () => {
    const sk = new ScoreKeeper(300, 'advanced', { zeroDurationEvents: 3 });
    fill(sk);
    sk.activateZero();
    const m = multiplierFor(sk.combo + 1);
    const r = sk.register(cleanChange());
    expect(r.strumPoints).toBe(100 * m * 2);
    expect(r.changePoints).toBe(150 * m * 2);
    expect(r.zeroBonus).toBe((100 + 150) * m);
    const r2 = sk.register('miss'); // a miss doesn't end it early
    expect(r2.points).toBe(0);
    expect(r2.zeroActive).toBe(true);
    expect(r2.zeroEnded).toBe(false);
    const r3 = sk.register('good');
    expect(r3.zeroEnded).toBe(true);
    expect(r3.zeroActive).toBe(false);
    expect(sk.zeroActivations).toBe(1);
    expect(sk.zeroBonus).toBe(r.zeroBonus + r3.zeroBonus);
    const s = sk.summary();
    expect(s.zeroActivations).toBe(1);
    expect(s.zeroBonus).toBe(sk.zeroBonus);
    // Outside Zero Mode: no bonus.
    expect(sk.register('perfect').zeroBonus).toBe(0);
  });

  it('counts several activations in one song', () => {
    const sk = new ScoreKeeper(2000, 'pro', { zeroDurationEvents: 2 });
    for (let k = 0; k < 5; k++) {
      fill(sk);
      expect(sk.activateZero()).toBe(true);
      sk.register('perfect');
      sk.register('perfect');
      expect(sk.isZeroActive).toBe(false);
    }
    expect(sk.summary().zeroActivations).toBe(5);
  });

  it('tracks the longest clean-change streak', () => {
    const sk = new ScoreKeeper(100, 'advanced');
    for (let i = 0; i < 4; i++) sk.register(cleanChange());
    sk.register('perfect'); // a non-change strum doesn't break the streak
    for (let i = 0; i < 3; i++) sk.register(cleanChange());
    sk.register(wrongChange());
    sk.register(cleanChange());
    expect(sk.maxCleanStreak).toBe(7);
    expect(sk.summary().maxCleanStreak).toBe(7);
    sk.reset();
    expect(sk.maxCleanStreak).toBe(0);
    expect(sk.zeroActivations).toBe(0);
  });
});
