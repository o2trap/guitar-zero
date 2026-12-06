#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Downloads the stem-separation model named in src/stems/model.ts (`modelInfo`) for the CI smoke
 * test, and verifies its size and SHA-256 against the pinned values (prints the actual hash).
 *
 * Usage:
 *   node scripts/stems/fetch-model.mjs --plan            # print cache key/path (also to $GITHUB_OUTPUT)
 *   node scripts/stems/fetch-model.mjs <dir>             # download into <dir> if missing, verify
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync, appendFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
let info;
try {
  ({ modelInfo: info } = await server.ssrLoadModule('/src/stems/model.ts'));
} finally {
  await server.close();
}

const fileName = info.url.split('/').pop();
const arg = process.argv[2];

if (arg === '--plan') {
  const dir = resolve(process.env.RUNNER_TEMP ?? '/tmp', 'stems-model');
  const key = `stems-model-${createHash('sha1').update(info.url).digest('hex').slice(0, 16)}`;
  console.log(`model: ${info.name}\nurl: ${info.url}\nbytes: ${info.bytes}\nsha256 (pinned): ${info.sha256 ?? '(none)'}`);
  console.log(`cache key: ${key}\ncache path: ${dir}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\ndir=${dir}\nfile=${resolve(dir, fileName)}\n`);
  process.exit(0);
}
if (!arg) {
  console.error('usage: fetch-model.mjs --plan | <dir>');
  process.exit(2);
}

async function sha256File(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

mkdirSync(arg, { recursive: true });
const dest = resolve(arg, fileName);
if (existsSync(dest) && statSync(dest).size === info.bytes) {
  console.log(`cached: ${dest}`);
} else {
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      const t0 = Date.now();
      const res = await fetch(info.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
      renameSync(part, dest);
      console.log(`downloaded ${statSync(dest).size} bytes in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      break;
    } catch (e) {
      if (existsSync(part)) unlinkSync(part);
      if (attempt >= 3) throw e;
      console.log(`download failed (${e.message}), retrying`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
}
const size = statSync(dest).size;
const sha = await sha256File(dest);
console.log(`file: ${dest}\nbytes: ${size} (pinned ${info.bytes})\nsha256: ${sha} (pinned ${info.sha256 ?? 'none'})`);
if (size !== info.bytes || (info.sha256 && sha !== info.sha256)) {
  unlinkSync(dest);
  console.error('Model file does not match modelInfo (size/sha256). Update src/stems/model.ts deliberately if the pinned file changed.');
  process.exit(1);
}
