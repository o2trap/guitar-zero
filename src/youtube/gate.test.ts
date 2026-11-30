import { describe, expect, it } from 'vitest';
import { PlaybackGate, type GateDecision } from './gate';
import { YT_STATE } from './ytApi';

const BLOCK = 4096 / 48000; // ~85 ms
const RATE = 2;

/** Drive the gate with blocks; `song(ctx)` and `state(ctx)` describe the player. */
function drive(
  gate: PlaybackGate,
  from: number,
  to: number,
  song: (ctx: number) => number,
  state: (ctx: number) => number = () => YT_STATE.PLAYING,
  rate = RATE,
): Array<GateDecision & { ctx: number }> {
  const out: Array<GateDecision & { ctx: number }> = [];
  for (let ctx = from; ctx < to - 1e-9; ctx += BLOCK) {
    out.push({ ctx, ...gate.update({ ctxTime: ctx, songTime: song(ctx), state: state(ctx), rate }) });
  }
  return out;
}

describe('PlaybackGate', () => {
  it('warms up, then accepts steady playback at the expected rate', () => {
    const g = new PlaybackGate();
    const d = drive(g, 0, 3, (t) => 5 + RATE * t);
    const firstAccept = d.find((x) => x.accept)!;
    expect(firstAccept.ctx).toBeGreaterThanOrEqual(0.4 - 1e-9);
    expect(firstAccept.ctx).toBeLessThan(0.6);
    expect(d.filter((x) => x.ctx < 0.4).every((x) => !x.accept && x.warmingUp && x.status === 'playing')).toBe(true);
    expect(d.filter((x) => x.ctx >= 0.6).every((x) => x.accept && x.status === 'playing')).toBe(true);
  });

  it('tolerates jitter in getCurrentTime', () => {
    const g = new PlaybackGate();
    let s = 1;
    const jitter = () => {
      s = (s * 16807) % 2147483647;
      return ((s / 2147483647) * 2 - 1) * 0.03;
    };
    const d = drive(g, 0, 10, (t) => RATE * t + jitter());
    expect(d.filter((x) => x.ctx > 0.6).every((x) => x.accept)).toBe(true);
  });

  it('drops non-PLAYING states with the right status', () => {
    const g = new PlaybackGate();
    expect(g.update({ ctxTime: 0, songTime: 0, state: YT_STATE.PAUSED, rate: RATE }).status).toBe('paused');
    expect(g.update({ ctxTime: 0.1, songTime: 0, state: YT_STATE.CUED, rate: RATE }).status).toBe('paused');
    expect(g.update({ ctxTime: 0.2, songTime: 0, state: YT_STATE.UNSTARTED, rate: RATE }).status).toBe('paused');
    expect(g.update({ ctxTime: 0.3, songTime: 0, state: YT_STATE.BUFFERING, rate: RATE })).toMatchObject({
      accept: false,
      status: 'buffering',
      suspect: false,
    });
    expect(g.update({ ctxTime: 0.4, songTime: 0, state: YT_STATE.ENDED, rate: RATE }).status).toBe('ended');
    expect(g.status).toBe('ended');
  });

  it('detects an ad (PLAYING, frozen song time) as a suspect drop, then re-warms after it', () => {
    const g = new PlaybackGate();
    // Plays 0..3 s ctx, ad (frozen at song 6) 3..8 s, content resumes from 6 at 8 s.
    const song = (t: number) => (t < 3 ? RATE * t : t < 8 ? 6 : 6 + RATE * (t - 8));
    const d = drive(g, 0, 11, song);
    const firstDrop = d.find((x) => x.ctx >= 3 && !x.accept)!;
    expect(firstDrop.ctx).toBeLessThan(3 + 0.3); // detected within ~0.3 s
    expect(firstDrop).toMatchObject({ status: 'ad-or-stalled', suspect: true });
    expect(d.filter((x) => x.ctx > 3.3 && x.ctx < 8).every((x) => !x.accept && x.status === 'ad-or-stalled')).toBe(true);
    // Status stays 'ad-or-stalled' during the warm-up after the ad; accepted again after warm-up.
    const resumed = d.find((x) => x.ctx >= 8 && x.accept)!;
    expect(resumed.ctx).toBeGreaterThanOrEqual(8 + 0.4 - 1e-9);
    expect(resumed.ctx).toBeLessThan(8 + 0.8);
    expect(d.filter((x) => x.ctx >= 8 && x.ctx < resumed.ctx).every((x) => x.status === 'ad-or-stalled')).toBe(true);
  });

  it('detects a stall that keeps state PLAYING (slow progress beyond tolerance)', () => {
    const g = new PlaybackGate();
    const d = drive(g, 0, 4, (t) => (t < 2 ? RATE * t : 4 + 0.5 * RATE * (t - 2)));
    expect(d.filter((x) => x.ctx > 2.5).every((x) => !x.accept && x.status === 'ad-or-stalled')).toBe(true);
  });

  it('accepts progress within 25 % of the rate and rejects beyond', () => {
    const ok = new PlaybackGate();
    expect(drive(ok, 0, 3, (t) => 1.85 * t).filter((x) => x.ctx > 0.6).every((x) => x.accept)).toBe(true);
    const bad = new PlaybackGate();
    expect(drive(bad, 0, 3, (t) => 1.4 * t).some((x) => x.accept)).toBe(false);
  });

  it('flags a seek as a discontinuity (not suspect) and re-warms', () => {
    const g = new PlaybackGate();
    const song = (t: number) => (t < 2 ? RATE * t : 30 + RATE * (t - 2));
    const d = drive(g, 0, 4, song);
    const jump = d.find((x) => x.ctx >= 2)!;
    expect(jump).toMatchObject({ accept: false, discontinuity: true, suspect: false });
    expect(d.filter((x) => x.ctx >= 2 && x.ctx < 2.4).every((x) => !x.accept)).toBe(true);
    expect(d.filter((x) => x.ctx > 2.6).every((x) => x.accept)).toBe(true);
    // Backward seeks too.
    const g2 = new PlaybackGate();
    const d2 = drive(g2, 0, 3, (t) => (t < 2 ? 40 + RATE * t : 10 + RATE * (t - 2)));
    expect(d2.find((x) => x.ctx >= 2)!.discontinuity).toBe(true);
  });

  it('a pause then resume requires a new warm-up', () => {
    const g = new PlaybackGate();
    const state = (t: number) => (t >= 2 && t < 3 ? YT_STATE.PAUSED : YT_STATE.PLAYING);
    const song = (t: number) => (t < 2 ? RATE * t : t < 3 ? 4 : 4 + RATE * (t - 3));
    const d = drive(g, 0, 5, song, state);
    expect(d.filter((x) => x.ctx >= 2 && x.ctx < 3).every((x) => x.status === 'paused' && !x.accept)).toBe(true);
    expect(d.filter((x) => x.ctx >= 3 && x.ctx < 3.4).every((x) => !x.accept && x.warmingUp)).toBe(true);
    expect(d.filter((x) => x.ctx > 3.6).every((x) => x.accept)).toBe(true);
  });

  it('restarts when the expected rate changes', () => {
    const g = new PlaybackGate();
    drive(g, 0, 2, (t) => 2 * t, undefined, 2);
    const d = g.update({ ctxTime: 2.1, songTime: 4.15, state: YT_STATE.PLAYING, rate: 1.5 });
    expect(d).toMatchObject({ accept: false, warmingUp: true });
  });

  it('reset() forgets the run', () => {
    const g = new PlaybackGate();
    drive(g, 0, 2, (t) => 2 * t);
    g.reset();
    expect(g.update({ ctxTime: 2.1, songTime: 4.2, state: YT_STATE.PLAYING, rate: 2 }).accept).toBe(false);
  });
});
