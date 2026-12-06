/**
 * Minimal Ogg Opus muxer (RFC 3533 pages + RFC 7845 Opus mapping) for packets from WebCodecs'
 * AudioEncoder, which emits raw Opus packets without a container. Pure; no DOM.
 */

const OGG_CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** Ogg's CRC-32 (poly 0x04C11DB7, MSB first, init 0, no final xor). */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return crc >>> 0;
}

const FLAG_CONTINUED = 0x01;
const FLAG_BOS = 0x02;
const FLAG_EOS = 0x04;

/** One Ogg page holding whole packets (no packet spans pages: Opus packets are < 64 KiB). */
export function oggPage(packets: readonly Uint8Array[], granule: bigint, serial: number, sequence: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  let bodyLen = 0;
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
    bodyLen += p.length;
  }
  if (lacing.length > 255) throw new RangeError('too many segments for one Ogg page');
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const dv = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
  page[4] = 0; // version
  page[5] = flags;
  dv.setBigInt64(6, granule, true);
  dv.setUint32(14, serial >>> 0, true);
  dv.setUint32(18, sequence >>> 0, true);
  dv.setUint32(22, 0, true); // CRC placeholder
  page[26] = lacing.length;
  page.set(lacing, 27);
  let off = 27 + lacing.length;
  for (const p of packets) {
    page.set(p, off);
    off += p.length;
  }
  dv.setUint32(22, oggCrc(page), true);
  return page;
}

function ascii(s: string): number[] {
  return Array.from(s, (c) => c.charCodeAt(0));
}

/** RFC 7845 identification header. */
export function opusHead(channels: number, preSkip: number, inputSampleRate: number): Uint8Array {
  const h = new Uint8Array(19);
  const dv = new DataView(h.buffer);
  h.set(ascii('OpusHead'), 0);
  h[8] = 1; // version
  h[9] = channels;
  dv.setUint16(10, preSkip, true);
  dv.setUint32(12, inputSampleRate, true);
  dv.setInt16(16, 0, true); // output gain
  h[18] = 0; // mapping family 0 (mono/stereo)
  return h;
}

/** RFC 7845 comment header (vendor string, no user comments). */
export function opusTags(vendor = 'Guitar Zero'): Uint8Array {
  const v = new TextEncoder().encode(vendor);
  const h = new Uint8Array(8 + 4 + v.length + 4);
  const dv = new DataView(h.buffer);
  h.set(ascii('OpusTags'), 0);
  dv.setUint32(8, v.length, true);
  h.set(v, 12);
  dv.setUint32(12 + v.length, 0, true);
  return h;
}

/** Pre-skip from an OpusHead (e.g. AudioEncoder's decoderConfig.description), or null. */
export function preSkipFromOpusHead(desc: ArrayBuffer | ArrayBufferView | undefined | null): number | null {
  if (!desc) return null;
  const b = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
  if (b.length < 19 || String.fromCharCode(...b.subarray(0, 8)) !== 'OpusHead') return null;
  return b[10] | (b[11] << 8);
}

export interface OggOpusOptions {
  channels: number;
  /** Samples (48 kHz) the decoder drops at the start (encoder lookahead). */
  preSkip: number;
  /** Original sample rate (informative, stored in the header). */
  inputSampleRate: number;
  /** Real audio length in 48 kHz samples (end trimming on the last page). */
  totalSamples: number;
  serial?: number;
  /** Target page body size in bytes. Default 8 KiB. */
  pageBytes?: number;
}

/**
 * Mux Opus packets into an Ogg Opus file. `durations[i]` = samples (at 48 kHz) decoded from
 * packet i (960 for 20 ms frames).
 */
export function muxOggOpus(packets: readonly Uint8Array[], durations: readonly number[], o: OggOpusOptions): Uint8Array {
  if (packets.length !== durations.length) throw new RangeError('packets and durations differ in length');
  const serial = o.serial ?? 0x475a3031; // "GZ01"
  const target = o.pageBytes ?? 8192;
  const pages: Uint8Array[] = [];
  let seq = 0;
  pages.push(oggPage([opusHead(o.channels, o.preSkip, o.inputSampleRate)], 0n, serial, seq++, FLAG_BOS));
  pages.push(oggPage([opusTags()], 0n, serial, seq++, 0));
  const end = BigInt(o.preSkip + o.totalSamples);
  // Granule = PCM samples (48 kHz) decoded up to the end of the page, INCLUDING the pre-skip
  // samples the decoder later drops (RFC 7845 §4). The last page is trimmed to pre-skip + length.
  let granule = 0;
  let cur: Uint8Array[] = [];
  let curBytes = 0;
  let curSegs = 0;
  const flushPage = (last: boolean) => {
    if (cur.length === 0 && !last) return;
    let g = BigInt(granule);
    if (last && g > end) g = end;
    pages.push(oggPage(cur, g, serial, seq++, last ? FLAG_EOS : 0));
    cur = [];
    curBytes = 0;
    curSegs = 0;
  };
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    const segs = Math.floor(p.length / 255) + 1;
    if (cur.length > 0 && (curSegs + segs > 255 || curBytes + p.length > target)) flushPage(false);
    cur.push(p);
    curBytes += p.length;
    curSegs += segs;
    granule += durations[i];
  }
  flushPage(true);
  let len = 0;
  for (const pg of pages) len += pg.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const pg of pages) {
    out.set(pg, off);
    off += pg.length;
  }
  return out;
}

/** Test/diagnostic helper: split an Ogg stream into pages and packets (single logical stream). */
export function demuxOgg(bytes: Uint8Array): { pages: Array<{ granule: bigint; flags: number; sequence: number; crcOk: boolean }>; packets: Uint8Array[] } {
  const pages: Array<{ granule: bigint; flags: number; sequence: number; crcOk: boolean }> = [];
  const packets: Uint8Array[] = [];
  let partial: number[] = [];
  let off = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (off + 27 <= bytes.length) {
    if (bytes[off] !== 0x4f || bytes[off + 1] !== 0x67 || bytes[off + 2] !== 0x67 || bytes[off + 3] !== 0x53) throw new Error(`no OggS at ${off}`);
    const flags = bytes[off + 5];
    const granule = dv.getBigInt64(off + 6, true);
    const sequence = dv.getUint32(off + 18, true);
    const storedCrc = dv.getUint32(off + 22, true);
    const nSeg = bytes[off + 26];
    const lacing = bytes.subarray(off + 27, off + 27 + nSeg);
    let bodyLen = 0;
    for (const l of lacing) bodyLen += l;
    const pageLen = 27 + nSeg + bodyLen;
    const copy = bytes.slice(off, off + pageLen);
    copy[22] = copy[23] = copy[24] = copy[25] = 0;
    pages.push({ granule, flags, sequence, crcOk: oggCrc(copy) === storedCrc });
    if (!(flags & FLAG_CONTINUED) && partial.length) partial = [];
    let p = off + 27 + nSeg;
    for (const l of lacing) {
      for (let k = 0; k < l; k++) partial.push(bytes[p + k]);
      p += l;
      if (l < 255) {
        packets.push(Uint8Array.from(partial));
        partial = [];
      }
    }
    off += pageLen;
  }
  return { pages, packets };
}
