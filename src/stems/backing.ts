/**
 * The guitar-less backing track: sum of every stem except guitar, and its compact encoding for
 * storage (src/storage/stems.ts) and playback (an <audio> element).
 *
 * Encoding: Opus (WebCodecs AudioEncoder, 160 kb/s, 48 kHz) in an Ogg container (ogg.ts) when the
 * browser can both encode and play it; otherwise 16-bit PCM WAV (about 10 MB per stereo minute
 * at 44.1 kHz). Both decode to the same timeline as the original song: Ogg pre-skip and end
 * trimming are set, so sample 0 of the backing is sample 0 of the song.
 */
import { resample } from '../analysis/resample';
import { muxOggOpus, preSkipFromOpusHead } from './ogg';
import { MODEL_SAMPLE_RATE, STEM_NAMES, type StemName, type Stems, type StereoBuffer } from './types';

export interface Backing extends StereoBuffer {
  sampleRate: number;
}

/** Bump when separation output changes enough that stored backings should be regenerated. */
export const BACKING_VERSION = 1;

/** Storage key for a song's backing track (versioned). */
export function backingKey(songId: string): string {
  return `backing-v${BACKING_VERSION}:${songId}`;
}

/** Sum every stem except `exclude` (default guitar). Stems are 44.1 kHz. */
export function makeBacking(stems: Stems, exclude: readonly StemName[] = ['guitar']): Backing {
  const names = STEM_NAMES.filter((s) => !exclude.includes(s));
  const n = stems[STEM_NAMES[0]].left.length;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (const s of names) {
    const st = stems[s];
    if (st.left.length !== n || st.right.length !== n) throw new RangeError(`stem ${s} has a different length`);
    for (let i = 0; i < n; i++) {
      left[i] += st.left[i];
      right[i] += st.right[i];
    }
  }
  return { left, right, sampleRate: MODEL_SAMPLE_RATE };
}

/** Gain that keeps the peak at or below -0.01 dBFS (1 if already below). */
export function safetyGain(b: StereoBuffer): number {
  let peak = 0;
  for (let i = 0; i < b.left.length; i++) {
    const a = Math.abs(b.left[i]);
    const c = Math.abs(b.right[i]);
    if (a > peak) peak = a;
    if (c > peak) peak = c;
  }
  return peak > 0.999 ? 0.999 / peak : 1;
}

/** 16-bit PCM stereo WAV. */
export function encodeWavStereo16(b: Backing, gain = safetyGain(b)): Blob {
  const n = b.left.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const dv = new DataView(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + n * 4, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 2, true);
  dv.setUint32(24, b.sampleRate, true);
  dv.setUint32(28, b.sampleRate * 4, true);
  dv.setUint16(32, 4, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, n * 4, true);
  const pcm = new Int16Array(buf, 44, n * 2);
  for (let i = 0; i < n; i++) {
    pcm[2 * i] = toInt16(b.left[i] * gain);
    pcm[2 * i + 1] = toInt16(b.right[i] * gain);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function toInt16(x: number): number {
  const v = Math.round(x * 32767);
  return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}

const OPUS_RATE = 48000;
const OPUS_BITRATE = 160_000;
/** libopus lookahead at 48 kHz (2.5 ms + 4 ms) when the encoder does not report its OpusHead. */
const DEFAULT_PRE_SKIP = 312;

/* Minimal WebCodecs typings (not in TS 5.6's DOM lib for every target). */
interface EncodedChunkLike {
  byteLength: number;
  duration: number | null;
  copyTo(dst: Uint8Array): void;
}
interface AudioEncoderLike {
  configure(c: object): void;
  encode(d: unknown): void;
  flush(): Promise<void>;
  close(): void;
  encodeQueueSize: number;
}
interface AudioEncoderCtor {
  new (init: { output: (c: EncodedChunkLike, meta?: { decoderConfig?: { description?: ArrayBuffer | ArrayBufferView } }) => void; error: (e: Error) => void }): AudioEncoderLike;
  isConfigSupported(c: object): Promise<{ supported?: boolean }>;
}
interface AudioDataCtor {
  new (init: { format: 'f32-planar'; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }): { close(): void };
}

function webCodecs(): { AudioEncoder: AudioEncoderCtor; AudioData: AudioDataCtor } | null {
  const g = globalThis as unknown as { AudioEncoder?: AudioEncoderCtor; AudioData?: AudioDataCtor };
  return g.AudioEncoder && g.AudioData ? { AudioEncoder: g.AudioEncoder, AudioData: g.AudioData } : null;
}

const OPUS_CONFIG = { codec: 'opus', sampleRate: OPUS_RATE, numberOfChannels: 2, bitrate: OPUS_BITRATE };

/** True if this browser can encode Opus with WebCodecs and play Ogg Opus in <audio>. */
export async function canEncodeOpus(): Promise<boolean> {
  const wc = webCodecs();
  if (!wc) return false;
  if (typeof document !== 'undefined') {
    try {
      if (!document.createElement('audio').canPlayType('audio/ogg; codecs="opus"')) return false;
    } catch {
      return false;
    }
  }
  try {
    return (await wc.AudioEncoder.isConfigSupported(OPUS_CONFIG)).supported === true;
  } catch {
    return false;
  }
}

async function to48k(b: Backing): Promise<{ left: Float32Array; right: Float32Array }> {
  if (b.sampleRate === OPUS_RATE) return { left: b.left, right: b.right };
  const outLen = Math.round((b.left.length * OPUS_RATE) / b.sampleRate);
  // Native resampler where available (fast, off the JS thread); else windowed sinc.
  if (typeof OfflineAudioContext === 'function' && outLen > 0) {
    try {
      const ctx = new OfflineAudioContext(2, outLen, OPUS_RATE);
      const buf = ctx.createBuffer(2, b.left.length, b.sampleRate);
      buf.copyToChannel(b.left, 0);
      buf.copyToChannel(b.right, 1);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
      const out = await ctx.startRendering();
      return { left: out.getChannelData(0), right: out.getChannelData(1) };
    } catch {
      // fall through
    }
  }
  return { left: resample(b.left, b.sampleRate, OPUS_RATE), right: resample(b.right, b.sampleRate, OPUS_RATE) };
}

/** Opus in Ogg via WebCodecs. Rejects if WebCodecs Opus is unavailable. */
export async function encodeOpusOgg(b: Backing, gain = safetyGain(b)): Promise<Blob> {
  const wc = webCodecs();
  if (!wc) throw new Error('WebCodecs AudioEncoder is not available');
  const { left, right } = await to48k(b);
  const total = left.length;
  const packets: Uint8Array[] = [];
  const durations: number[] = [];
  let preSkip: number | null = null;
  let failure: Error | null = null;
  const enc = new wc.AudioEncoder({
    output: (chunk, meta) => {
      const p = new Uint8Array(chunk.byteLength);
      chunk.copyTo(p);
      packets.push(p);
      durations.push(chunk.duration ? Math.round((chunk.duration * OPUS_RATE) / 1e6) : 960);
      preSkip ??= preSkipFromOpusHead(meta?.decoderConfig?.description);
    },
    error: (e) => {
      failure = e;
    },
  });
  try {
    enc.configure(OPUS_CONFIG);
    const block = OPUS_RATE; // 1 s per AudioData
    for (let start = 0; start < total; start += block) {
      if (failure) throw failure;
      const n = Math.min(block, total - start);
      const data = new Float32Array(2 * n);
      for (let i = 0; i < n; i++) {
        data[i] = left[start + i] * gain;
        data[n + i] = right[start + i] * gain;
      }
      const ad = new wc.AudioData({
        format: 'f32-planar',
        sampleRate: OPUS_RATE,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round((start * 1e6) / OPUS_RATE),
        data,
      });
      enc.encode(ad);
      ad.close();
      // Back-pressure: let the encoder drain instead of queueing the whole song.
      while (enc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 0));
    }
    await enc.flush();
    if (failure) throw failure;
  } finally {
    try {
      enc.close();
    } catch {
      // already closed
    }
  }
  if (packets.length === 0) throw new Error('Opus encoder produced no output');
  const bytes = muxOggOpus(packets, durations, {
    channels: 2,
    preSkip: preSkip ?? DEFAULT_PRE_SKIP,
    inputSampleRate: b.sampleRate,
    totalSamples: total,
  });
  return new Blob([bytes], { type: 'audio/ogg; codecs=opus' });
}

export interface EncodeOptions {
  /** 'auto' (default): Opus/Ogg if supported, else WAV. */
  format?: 'auto' | 'opus' | 'wav';
}

/**
 * Encode a backing for storage/playback: Ogg Opus where WebCodecs can, else 16-bit WAV. The Blob's
 * `type` tells which ('audio/ogg; codecs=opus' or 'audio/wav'). Peaks above 0 dBFS are scaled down.
 */
export async function encodeBacking(b: Backing, options: EncodeOptions = {}): Promise<Blob> {
  const format = options.format ?? 'auto';
  if (format === 'wav') return encodeWavStereo16(b);
  if (format === 'opus' || (await canEncodeOpus())) {
    try {
      return await encodeOpusOgg(b);
    } catch (err) {
      if (format === 'opus') throw err;
    }
  }
  return encodeWavStereo16(b);
}
