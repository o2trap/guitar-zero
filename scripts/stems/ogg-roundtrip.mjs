#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Validates the Ogg Opus muxer in src/stems/ogg.ts against ffmpeg (CI and local; needs ffmpeg with
 * libopus): ffmpeg encodes a test signal to Ogg Opus, we demux its Opus packets and re-mux them
 * with muxOggOpus (as backing.ts does with WebCodecs packets), then ffmpeg must decode our file
 * without errors to exactly the same samples, and with the same length (pre-skip/end trimming).
 *
 * Usage: node scripts/stems/ogg-roundtrip.mjs [workdir]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'ogg-rt-'));
mkdirSync(work, { recursive: true });

/** Samples per channel at 48 kHz in an Opus packet, from its TOC byte (RFC 6716 §3.1). */
function opusPacketSamples(p) {
  const toc = p[0];
  const config = toc >> 3;
  let frame;
  if (config < 12) frame = [480, 960, 1920, 2880][config & 3];
  else if (config < 16) frame = [480, 960][config & 1];
  else frame = [120, 240, 480, 960][config & 3];
  const c = toc & 3;
  const count = c === 0 ? 1 : c === 3 ? p[1] & 0x3f : 2;
  return frame * count;
}

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
let ok = true;
try {
  const ogg = await server.ssrLoadModule('/src/stems/ogg.ts');
  const ref = join(work, 'ref.ogg');
  const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  // 4.321 s stereo: two tones + noise, at 44.1 kHz (the backing's rate) -> libopus resamples to 48 kHz.
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4.321:sample_rate=44100', '-f', 'lavfi', '-i', 'anoisesrc=d=4.321:c=pink:r=44100:a=0.1',
    '-filter_complex', '[0][1]amerge=inputs=2', '-c:a', 'libopus', '-b:a', '128k', ref]);
  const { pages, packets } = ogg.demuxOgg(new Uint8Array(readFileSync(ref)));
  if (!pages.every((p) => p.crcOk)) throw new Error('our CRC disagrees with ffmpeg pages');
  const head = packets[0];
  const preSkip = ogg.preSkipFromOpusHead(head);
  const channels = head[9];
  const audio = packets.slice(2);
  const durations = audio.map(opusPacketSamples);
  const lastGranule = Number(pages[pages.length - 1].granule);
  const totalSamples = lastGranule - preSkip;
  console.log(`ffmpeg: ${pages.length} pages, ${audio.length} packets, pre-skip ${preSkip}, ${totalSamples} samples @48k`);
  const mine = ogg.muxOggOpus(audio, durations, { channels, preSkip, inputSampleRate: 44100, totalSamples });
  const ours = join(work, 'ours.ogg');
  writeFileSync(ours, mine);
  const decode = (file) => ff(['-i', file, '-f', 'f32le', '-ac', '2', '-ar', '48000', '-']);
  const a = new Float32Array(new Uint8Array(decode(ref)).buffer);
  const b = new Float32Array(new Uint8Array(decode(ours)).buffer);
  let maxDiff = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
  console.log(`decoded: reference ${a.length / 2} samples, ours ${b.length / 2} samples, max |diff| ${maxDiff}`);
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate:format=duration', '-of', 'compact', ours]).toString().trim();
  console.log(`ffprobe ours: ${probe}`);
  if (a.length !== b.length || maxDiff > 1e-6) ok = false;
  // Strict decode (any container error is fatal).
  ff(['-xerror', '-err_detect', 'crccheck+bitstream+buffer+explode', '-i', ours, '-f', 'null', '-']);
} catch (e) {
  console.error(e?.stderr?.toString() || e);
  ok = false;
} finally {
  await server.close();
}
console.log(ok ? 'OGG ROUNDTRIP PASSED' : 'OGG ROUNDTRIP FAILED');
process.exit(ok ? 0 : 1);
