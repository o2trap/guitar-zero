/**
 * Synthesised UI / game sound effects. Every sound is generated at runtime
 * from oscillators and noise (no samples), so there is nothing to license.
 *
 * Also owns the app's single shared AudioContext, created lazily on the first
 * user gesture so iOS Safari unlocks audio.
 */

export type SfxName = 'click' | 'select' | 'back' | 'hit' | 'perfect' | 'miss' | 'count' | 'go' | 'combo' | 'zeroOn' | 'zeroOff' | 'levelUp' | 'unlock';

type Ctor = typeof AudioContext;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let volume = 0.7;
let noiseBuf: AudioBuffer | null = null;

function ctor(): Ctor | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext;
}

/** The shared AudioContext (created on first call). Null if Web Audio is unavailable. */
export function getAudioContext(): AudioContext | null {
  if (ctx) return ctx;
  const C = ctor();
  if (!C) return null;
  try {
    ctx = new C({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
  master = ctx.createGain();
  master.gain.value = volume;
  master.connect(ctx.destination);
  return ctx;
}

/** Create/resume the context and play one silent frame (iOS unlock). Call from a user gesture. */
export function unlockAudio(): void {
  const c = getAudioContext();
  if (!c) return;
  if (c.state === 'suspended') void c.resume().catch(() => undefined);
  try {
    const b = c.createBuffer(1, 1, c.sampleRate);
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(c.destination);
    s.start();
  } catch {
    /* ignore */
  }
}

let unlockInstalled = false;
/** Install one-shot gesture listeners that unlock audio. Safe to call repeatedly. */
export function installAudioUnlock(): void {
  if (unlockInstalled || typeof window === 'undefined') return;
  unlockInstalled = true;
  const events = ['pointerdown', 'keydown', 'touchend'] as const;
  const handler = () => {
    unlockAudio();
    if (ctx && ctx.state === 'running') events.forEach((e) => window.removeEventListener(e, handler, true));
  };
  events.forEach((e) => window.addEventListener(e, handler, true));
}

function noise(c: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
  const len = Math.floor(c.sampleRate * 0.5);
  noiseBuf = c.createBuffer(1, len, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  let seed = 1234567;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (seed / 0x3fffffff) - 1;
  }
  return noiseBuf;
}

interface Tone {
  type: OscillatorType;
  from: number;
  to?: number;
  start?: number;
  dur: number;
  gain: number;
  detune?: number;
}

function tone(c: AudioContext, out: AudioNode, t0: number, t: Tone): void {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = t.type;
  if (t.detune) o.detune.value = t.detune;
  const s = t0 + (t.start ?? 0);
  o.frequency.setValueAtTime(t.from, s);
  if (t.to !== undefined) o.frequency.exponentialRampToValueAtTime(t.to, s + t.dur);
  g.gain.setValueAtTime(0.0001, s);
  g.gain.exponentialRampToValueAtTime(t.gain, s + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, s + t.dur);
  o.connect(g).connect(out);
  o.start(s);
  o.stop(s + t.dur + 0.02);
}

function burst(c: AudioContext, out: AudioNode, t0: number, dur: number, freq: number, q: number, gain: number): void {
  const src = c.createBufferSource();
  src.buffer = noise(c);
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(out);
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

const recipes: Record<SfxName, (c: AudioContext, out: AudioNode, t: number) => void> = {
  click: (c, o, t) => tone(c, o, t, { type: 'square', from: 1400, to: 900, dur: 0.035, gain: 0.12 }),
  select: (c, o, t) => {
    tone(c, o, t, { type: 'triangle', from: 660, dur: 0.07, gain: 0.25 });
    tone(c, o, t, { type: 'triangle', from: 990, start: 0.06, dur: 0.11, gain: 0.25 });
  },
  back: (c, o, t) => tone(c, o, t, { type: 'triangle', from: 560, to: 250, dur: 0.14, gain: 0.25 }),
  hit: (c, o, t) => {
    burst(c, o, t, 0.06, 2600, 1.2, 0.35);
    tone(c, o, t, { type: 'sine', from: 330, to: 220, dur: 0.08, gain: 0.2 });
  },
  perfect: (c, o, t) => {
    burst(c, o, t, 0.05, 3200, 1.5, 0.3);
    tone(c, o, t, { type: 'triangle', from: 880, dur: 0.08, gain: 0.18 });
    tone(c, o, t, { type: 'triangle', from: 1320, start: 0.04, dur: 0.12, gain: 0.16 });
    tone(c, o, t, { type: 'sine', from: 2640, start: 0.07, dur: 0.15, gain: 0.08 });
  },
  miss: (c, o, t) => {
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    lp.connect(o);
    tone(c, lp, t, { type: 'sawtooth', from: 120, to: 60, dur: 0.2, gain: 0.3 });
    tone(c, lp, t, { type: 'sawtooth', from: 123, to: 62, dur: 0.2, gain: 0.25, detune: 30 });
  },
  count: (c, o, t) => tone(c, o, t, { type: 'sine', from: 880, dur: 0.12, gain: 0.35 }),
  go: (c, o, t) => {
    for (const f of [660, 830, 990, 1320]) tone(c, o, t, { type: 'sawtooth', from: f, dur: 0.35, gain: 0.07 });
    burst(c, o, t, 0.2, 5000, 0.7, 0.15);
  },
  combo: (c, o, t) => {
    tone(c, o, t, { type: 'square', from: 400, to: 1600, dur: 0.25, gain: 0.09 });
    tone(c, o, t, { type: 'triangle', from: 800, to: 3200, start: 0.05, dur: 0.25, gain: 0.08 });
  },
  // Zero Mode on: a rising detuned saw sweep into a bright power-chord stab + noise whoosh.
  zeroOn: (c, o, t) => {
    burst(c, o, t, 0.45, 1800, 0.6, 0.22);
    tone(c, o, t, { type: 'sawtooth', from: 110, to: 880, dur: 0.32, gain: 0.08 });
    tone(c, o, t, { type: 'sawtooth', from: 112, to: 890, dur: 0.32, gain: 0.07, detune: 18 });
    for (const f of [440, 660, 880]) tone(c, o, t, { type: 'square', from: f, start: 0.3, dur: 0.45, gain: 0.05 });
    tone(c, o, t, { type: 'triangle', from: 1760, start: 0.34, dur: 0.4, gain: 0.06 });
  },
  // Zero Mode over: the same chord falling away.
  zeroOff: (c, o, t) => {
    for (const f of [660, 440]) tone(c, o, t, { type: 'triangle', from: f, to: f / 2, dur: 0.4, gain: 0.08 });
    burst(c, o, t, 0.25, 900, 0.8, 0.1);
  },
  // Level up: quick major arpeggio.
  levelUp: (c, o, t) => {
    [523, 659, 784, 1047].forEach((f, i) => tone(c, o, t, { type: 'triangle', from: f, start: i * 0.08, dur: 0.22, gain: 0.16 }));
    tone(c, o, t, { type: 'sine', from: 2093, start: 0.32, dur: 0.45, gain: 0.07 });
  },
  // Achievement / theme unlocked: two bell-like pings.
  unlock: (c, o, t) => {
    tone(c, o, t, { type: 'sine', from: 1319, dur: 0.3, gain: 0.14 });
    tone(c, o, t, { type: 'sine', from: 1976, start: 0.1, dur: 0.4, gain: 0.12 });
    tone(c, o, t, { type: 'triangle', from: 3951, start: 0.1, dur: 0.2, gain: 0.03 });
  },
};

export const sfx = {
  /** Play a named effect. `vol` (0..1) scales on top of the effects volume. */
  play(name: SfxName, vol = 1): void {
    if (volume <= 0 || vol <= 0) return;
    const c = getAudioContext();
    if (!c || !master || c.state === 'closed') return;
    if (c.state === 'suspended') void c.resume().catch(() => undefined);
    try {
      const g = c.createGain();
      g.gain.value = Math.min(1, vol);
      g.connect(master);
      recipes[name](c, g, c.currentTime + 0.005);
      setTimeout(() => g.disconnect(), 1000);
    } catch {
      /* never let a sound break the game */
    }
  },
  /** Effects volume 0..1. */
  setVolume(v: number): void {
    volume = Math.min(1, Math.max(0, v));
    if (master && ctx) master.gain.setTargetAtTime(volume, ctx.currentTime, 0.01);
  },
  getVolume(): number {
    return volume;
  },
};
