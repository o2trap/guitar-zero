/**
 * Renders the tutorial song's backing track at runtime with an
 * OfflineAudioContext: drums (synth kick / noise snare + hats), bass, a soft
 * pad and a guide guitar (Karplus-Strong from `src/mic/guitarSynth`). Nothing
 * is downloaded or shipped; the result is cached for the session.
 */
import { renderGuitarStrums } from '../play/micBridge';
import { demoArrangement, demoChart, type DemoArrangement } from './demoSong';

const SAMPLE_RATE = 44100;

type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

function offlineCtor(): OfflineCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { OfflineAudioContext?: OfflineCtor; webkitOfflineAudioContext?: OfflineCtor };
  return w.OfflineAudioContext ?? w.webkitOfflineAudioContext ?? null;
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const b = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = b.getChannelData(0);
  let seed = 22222;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    d[i] = seed / 0x3fffffff - 1;
  }
  return b;
}

function env(g: GainNode, t: number, peak: number, attack: number, decay: number): void {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function scheduleDrums(ctx: BaseAudioContext, out: AudioNode, drums: DemoArrangement['drums']): void {
  const noise = noiseBuffer(ctx, 0.4);
  for (const d of drums) {
    if (d.kind === 'kick') {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.setValueAtTime(140, d.time);
      o.frequency.exponentialRampToValueAtTime(45, d.time + 0.12);
      env(g, d.time, 0.9 * d.gain, 0.003, 0.28);
      o.connect(g).connect(out);
      o.start(d.time);
      o.stop(d.time + 0.35);
    } else {
      const s = ctx.createBufferSource();
      s.buffer = noise;
      const f = ctx.createBiquadFilter();
      f.type = d.kind === 'snare' ? 'bandpass' : 'highpass';
      f.frequency.value = d.kind === 'snare' ? 1800 : 7000;
      f.Q.value = d.kind === 'snare' ? 0.8 : 0.5;
      const g = ctx.createGain();
      env(g, d.time, (d.kind === 'snare' ? 0.5 : 0.12) * d.gain, 0.002, d.kind === 'snare' ? 0.18 : 0.05);
      s.connect(f).connect(g).connect(out);
      s.start(d.time);
      s.stop(d.time + 0.3);
      if (d.kind === 'snare') {
        const o = ctx.createOscillator();
        const og = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = 190;
        env(og, d.time, 0.25 * d.gain, 0.002, 0.08);
        o.connect(og).connect(out);
        o.start(d.time);
        o.stop(d.time + 0.15);
      }
    }
  }
}

function scheduleBass(ctx: BaseAudioContext, out: AudioNode, bass: DemoArrangement['bass']): void {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.connect(out);
  for (const n of bass) {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = n.freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, n.time);
    g.gain.exponentialRampToValueAtTime(0.32, n.time + 0.01);
    g.gain.exponentialRampToValueAtTime(0.12, n.time + n.dur * 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, n.time + n.dur);
    o.connect(g).connect(lp);
    o.start(n.time);
    o.stop(n.time + n.dur + 0.02);
  }
}

function schedulePad(ctx: BaseAudioContext, out: AudioNode, pad: DemoArrangement['pad']): void {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1300;
  lp.connect(out);
  for (const c of pad) {
    for (const f of c.freqs) {
      for (const detune of [-7, 7]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = detune;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, c.time);
        g.gain.exponentialRampToValueAtTime(0.018, c.time + 0.35);
        g.gain.setValueAtTime(0.018, c.time + c.dur - 0.25);
        g.gain.exponentialRampToValueAtTime(0.0001, c.time + c.dur);
        o.connect(g).connect(lp);
        o.start(c.time);
        o.stop(c.time + c.dur + 0.02);
      }
    }
  }
}

async function render(): Promise<AudioBuffer> {
  const Ctor = offlineCtor();
  if (!Ctor) throw new Error('This browser cannot generate audio (no OfflineAudioContext).');
  const chart = demoChart();
  const arr = demoArrangement(chart);
  const length = Math.ceil(chart.duration * SAMPLE_RATE);
  const ctx = new Ctor(1, length, SAMPLE_RATE);
  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(ctx.destination);
  scheduleDrums(ctx, master, arr.drums);
  scheduleBass(ctx, master, arr.bass);
  schedulePad(ctx, master, arr.pad);
  try {
    const gtr = renderGuitarStrums(arr.guitar, SAMPLE_RATE, { duration: chart.duration, seed: 5 });
    const b = ctx.createBuffer(1, gtr.length, SAMPLE_RATE);
    b.getChannelData(0).set(gtr);
    const s = ctx.createBufferSource();
    s.buffer = b;
    const g = ctx.createGain();
    g.gain.value = 0.7;
    s.connect(g).connect(master);
    s.start(0);
  } catch (err) {
    console.warn('Guide guitar unavailable', err);
  }
  return ctx.startRendering();
}

let cached: Promise<AudioBuffer> | null = null;

/** The tutorial backing track (rendered once per session). */
export function demoBacking(): Promise<AudioBuffer> {
  if (!cached) {
    cached = render().catch((err: unknown) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}
