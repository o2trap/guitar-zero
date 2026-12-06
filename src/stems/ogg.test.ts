import { describe, expect, it } from 'vitest';
import { demuxOgg, muxOggOpus, oggCrc, oggPage, opusHead, opusTags, preSkipFromOpusHead } from './ogg';

/** Bit-by-bit reference CRC (same polynomial, no table). */
function crcRef(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 24;
    for (let k = 0; k < 8; k++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    crc >>>= 0;
  }
  return crc >>> 0;
}

function packet(len: number, seed: number): Uint8Array {
  const p = new Uint8Array(len);
  for (let i = 0; i < len; i++) p[i] = (i * 13 + seed * 7) & 0xff;
  p[0] = 0xfc; // TOC: CELT 20 ms, stereo, 1 frame
  return p;
}

describe('ogg', () => {
  it('computes the Ogg CRC', () => {
    expect(oggCrc(new Uint8Array(0))).toBe(0);
    const data = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 0xff);
    expect(oggCrc(data)).toBe(crcRef(data));
    expect(oggCrc(new TextEncoder().encode('OggS'))).toBe(crcRef(new TextEncoder().encode('OggS')));
  });

  it('writes RFC 7845 headers', () => {
    const h = opusHead(2, 312, 44100);
    expect(new TextDecoder().decode(h.subarray(0, 8))).toBe('OpusHead');
    expect(h[9]).toBe(2);
    expect(preSkipFromOpusHead(h)).toBe(312);
    expect(new DataView(h.buffer).getUint32(12, true)).toBe(44100);
    expect(preSkipFromOpusHead(new Uint8Array(4))).toBeNull();
    expect(preSkipFromOpusHead(undefined)).toBeNull();
    expect(new TextDecoder().decode(opusTags().subarray(0, 8))).toBe('OpusTags');
  });

  it('laces packets of 255-multiple lengths with a terminating 0', () => {
    const page = oggPage([new Uint8Array(255), new Uint8Array(10)], 0n, 1, 0, 0);
    expect(page[26]).toBe(3);
    expect([...page.subarray(27, 30)]).toEqual([255, 0, 10]);
    const { packets } = demuxOgg(page);
    expect(packets.map((p) => p.length)).toEqual([255, 10]);
  });

  it('round-trips packets, sets granules (incl. pre-skip), BOS/EOS, sequence and valid CRCs', () => {
    const packets = Array.from({ length: 300 }, (_, i) => packet(100 + ((i * 37) % 400), i));
    const durations = packets.map(() => 960);
    const total = 300 * 960 - 312 - 500; // real audio shorter than the coded frames
    const bytes = muxOggOpus(packets, durations, { channels: 2, preSkip: 312, inputSampleRate: 44100, totalSamples: total, pageBytes: 4000 });
    const { pages, packets: out } = demuxOgg(bytes);
    expect(out.length).toBe(302);
    expect(preSkipFromOpusHead(out[0])).toBe(312);
    expect(new TextDecoder().decode(out[1].subarray(0, 8))).toBe('OpusTags');
    out.slice(2).forEach((p, i) => expect(p).toEqual(packets[i]));
    expect(pages.every((p) => p.crcOk)).toBe(true);
    expect(pages.map((p) => p.sequence)).toEqual(pages.map((_, i) => i));
    expect(pages[0].flags).toBe(2);
    expect(pages[pages.length - 1].flags).toBe(4);
    expect(pages[0].granule).toBe(0n);
    expect(pages[1].granule).toBe(0n);
    // Intermediate granules count every decoded sample so far; the last is trimmed to preSkip + total.
    const g = pages.slice(2).map((p) => Number(p.granule));
    for (let i = 1; i < g.length; i++) expect(g[i]).toBeGreaterThan(g[i - 1]);
    expect(g.slice(0, -1).every((v) => v % 960 === 0)).toBe(true);
    expect(g[g.length - 1]).toBe(312 + total);
  });

  it('never puts more than 255 lacing values on a page', () => {
    const packets = Array.from({ length: 600 }, (_, i) => packet(3, i));
    const bytes = muxOggOpus(packets, packets.map(() => 120), { channels: 2, preSkip: 0, inputSampleRate: 48000, totalSamples: 600 * 120, pageBytes: 1 << 20 });
    const { pages, packets: out } = demuxOgg(bytes);
    expect(out.length).toBe(602);
    expect(pages.length).toBeGreaterThanOrEqual(5);
  });

  it('rejects mismatched inputs', () => {
    expect(() => muxOggOpus([new Uint8Array(3)], [], { channels: 2, preSkip: 0, inputSampleRate: 48000, totalSamples: 0 })).toThrow();
  });
});
