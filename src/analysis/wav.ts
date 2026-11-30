/**
 * Tiny RIFF/WAVE reader + writer (Node eval tooling; no browser code uses it). Supports PCM 8/16/24/32-bit
 * integer and 32/64-bit float, plain or WAVE_FORMAT_EXTENSIBLE. Channels are averaged to mono.
 */

export interface DecodedWav {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file');
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let data: { offset: number; length: number } | null = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o);
    const size = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (id === 'fmt ') {
      let format = dv.getUint16(body, true);
      const channels = dv.getUint16(body + 2, true);
      const sampleRate = dv.getUint32(body + 4, true);
      const bits = dv.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = dv.getUint16(body + 24, true); // extensible: sub-format GUID
      fmt = { format, channels, sampleRate, bits };
    } else if (id === 'data') {
      data = { offset: body, length: Math.min(size, bytes.length - body) };
    }
    o = body + size + (size & 1);
  }
  if (!fmt) throw new Error('WAV: missing fmt chunk');
  if (!data) throw new Error('WAV: missing data chunk');
  const { format, channels, sampleRate, bits } = fmt;
  if (channels < 1) throw new Error('WAV: no channels');
  const bps = bits / 8;
  const frames = Math.floor(data.length / (bps * channels));
  const out = new Float32Array(frames);
  const read = sampleReader(dv, format, bits);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += read(data.offset + (i * channels + c) * bps);
    out[i] = s / channels;
  }
  return { samples: out, sampleRate, channels };
}

function sampleReader(dv: DataView, format: number, bits: number): (o: number) => number {
  if (format === 1) {
    if (bits === 8) return (o) => (dv.getUint8(o) - 128) / 128;
    if (bits === 16) return (o) => dv.getInt16(o, true) / 32768;
    if (bits === 24)
      return (o) => {
        const v = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getInt8(o + 2) << 16);
        return v / 8388608;
      };
    if (bits === 32) return (o) => dv.getInt32(o, true) / 2147483648;
  }
  if (format === 3) {
    if (bits === 32) return (o) => dv.getFloat32(o, true);
    if (bits === 64) return (o) => dv.getFloat64(o, true);
  }
  throw new Error(`WAV: unsupported encoding (format ${format}, ${bits} bit). Convert with: ffmpeg -i in.ext -ac 1 -ar 44100 out.wav`);
}

/** Encode mono float samples as 16-bit PCM WAV. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const n = samples.length;
  const buf = new Uint8Array(44 + n * 2);
  const dv = new DataView(buf.buffer);
  const w = (o: number, s: string) => [...s].forEach((ch, i) => dv.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF');
  dv.setUint32(4, 36 + n * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true);
  return buf;
}
