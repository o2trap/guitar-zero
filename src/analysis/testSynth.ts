/**
 * Test-only signal synthesis (no audio files: everything is generated). Strummed, harmonic-rich
 * "guitar-ish" chords with a little noise, and click tracks.
 */

const NOTE_PC: Record<string, number> = {
  C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11,
};

/** Open-position / barre style voicings as MIDI notes (low to high). */
export const VOICINGS: Record<string, number[]> = {
  C: [48, 52, 55, 60, 64],
  G: [43, 47, 50, 55, 59, 67],
  Am: [45, 52, 57, 60, 64],
  F: [41, 48, 53, 57, 60, 65],
  'F#m': [42, 49, 54, 57, 61, 66],
  D: [50, 57, 62, 66],
  'A#': [46, 53, 58, 62, 65], // A-shape barre, 1st fret
  'C#m': [49, 56, 61, 64, 68], // Am-shape barre, 4th fret
  E: [40, 47, 52, 56, 59, 64],
  A: [45, 52, 57, 61, 64],
  Dm: [50, 57, 62, 65],
  Bm: [47, 54, 59, 62, 66], // Am-shape barre, 2nd fret
  'G#': [44, 51, 56, 60, 63, 68], // E-shape barre, 4th fret
  Em: [40, 47, 52, 55, 59, 64],
};

export function midiToHz(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StrumOptions {
  sampleRate?: number;
  /** Seconds per chord. */
  chordSeconds?: number;
  /** Strums per second (a strum lands every 1/strumRate s, starting at each chord start). */
  strumRate?: number;
  noise?: number;
  seed?: number;
}

/** Render a chord progression as strummed audio. */
export function strummedProgression(chords: string[], opts: StrumOptions = {}): Float32Array {
  const sr = opts.sampleRate ?? 44100;
  const chordSeconds = opts.chordSeconds ?? 2;
  const strumPeriod = 1 / (opts.strumRate ?? 2);
  const rand = rng(opts.seed ?? 1);
  const total = Math.round(chords.length * chordSeconds * sr);
  const out = new Float32Array(total);
  const harmonics = 6;

  chords.forEach((name, ci) => {
    const voicing = VOICINGS[name] ?? triadVoicing(name);
    const chordStart = ci * chordSeconds;
    for (let s = 0; s < chordSeconds - 1e-9; s += strumPeriod) {
      const strumStart = chordStart + s;
      const strumEnd = Math.min(chordStart + chordSeconds, strumStart + strumPeriod);
      voicing.forEach((midi, stringIdx) => {
        const f0 = midiToHz(midi);
        const onset = strumStart + stringIdx * 0.012; // downstroke stagger
        const i0 = Math.round(onset * sr);
        const i1 = Math.min(total, Math.round(strumEnd * sr));
        const phase0 = rand() * 2 * Math.PI;
        for (let i = i0; i < i1; i++) {
          const t = (i - i0) / sr;
          const env = Math.min(1, t / 0.004) * Math.exp(-t / 0.5) * Math.min(1, (i1 - i) / (0.01 * sr));
          let v = 0;
          for (let k = 1; k <= harmonics; k++) {
            if (f0 * k > sr / 2) break;
            v += Math.sin(2 * Math.PI * f0 * k * t + phase0 * k) / Math.pow(k, 1.3);
          }
          out[i] += 0.15 * env * v;
        }
      });
    }
  });

  const noise = opts.noise ?? 0.01;
  let peak = 0;
  for (let i = 0; i < total; i++) {
    out[i] += noise * (rand() * 2 - 1);
    peak = Math.max(peak, Math.abs(out[i]));
  }
  if (peak > 0) for (let i = 0; i < total; i++) out[i] *= 0.8 / peak;
  return out;
}

/** Simple close triad voicing for any "X" / "Xm" label. */
function triadVoicing(name: string): number[] {
  const m = /^([A-G]#?)(m?)$/.exec(name);
  if (!m) throw new Error(`Unknown chord ${name}`);
  const root = 48 + NOTE_PC[m[1]];
  const third = m[2] ? 3 : 4;
  return [root - 12, root, root + third, root + 7, root + 12];
}

/** Click track: short decaying 1.5 kHz bursts plus a low thump, every 60/bpm seconds. */
export function clickTrack(bpm: number, seconds: number, sampleRate = 44100, seed = 7): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate));
  const rand = rng(seed);
  const period = 60 / bpm;
  for (let b = 0; b * period < seconds; b++) {
    const i0 = Math.round(b * period * sampleRate);
    const accent = b % 4 === 0 ? 1 : 0.7;
    for (let j = 0; j < 0.06 * sampleRate && i0 + j < out.length; j++) {
      const t = j / sampleRate;
      out[i0 + j] +=
        accent * (0.6 * Math.sin(2 * Math.PI * 1500 * t) * Math.exp(-t / 0.008) +
          0.5 * Math.sin(2 * Math.PI * 80 * t) * Math.exp(-t / 0.03));
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += 0.002 * (rand() * 2 - 1);
  return out;
}
