#!/usr/bin/env node
/**
 * Decode a feature dump from a GitHub Actions job log (e.g. `gh api repos/<o>/<r>/actions/jobs/<id>/logs > job.log`).
 * Strips the Actions timestamp prefixes, finds every
 *   =====GZ-FEATURES-BEGIN <dataset>===== ... =====GZ-FEATURES-END=====
 * block, base64-decodes + gunzips it (gzip's CRC checks integrity) and writes the JSON.
 *
 * Usage: node scripts/benchmark/extract-features.mjs <logfile> <out.json>
 * With several blocks in one log, writes <out>-<dataset>.json for each. Node built-ins only.
 * The JSON header carries the dataset licence and citation (CC BY 4.0): keep them with any copy.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [logFile, outFile] = process.argv.slice(2);
if (!logFile || !outFile) {
  console.error('usage: extract-features.mjs <logfile> <out.json>');
  process.exit(2);
}

// Same logic as extractFeatureBlocks() in features.ts (kept dependency-free here).
const TIMESTAMP_RE = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
const blocks = [];
let cur = null;
for (const raw of readFileSync(logFile, 'utf8').split(/\r?\n/)) {
  const line = raw.replace(TIMESTAMP_RE, '').trim();
  const begin = /^=====GZ-FEATURES-BEGIN (\S+)=====$/.exec(line);
  if (begin) {
    cur = { dataset: begin[1], parts: [] };
    continue;
  }
  if (line === '=====GZ-FEATURES-END=====') {
    if (cur) blocks.push({ dataset: cur.dataset, base64: cur.parts.join('') });
    cur = null;
    continue;
  }
  if (cur && /^[A-Za-z0-9+/=]+$/.test(line)) cur.parts.push(line);
}
if (cur) console.error(`[extract] WARNING: block for ${cur.dataset} has no END marker (log truncated?); skipped`);
if (!blocks.length) {
  console.error(`[extract] no =====GZ-FEATURES-BEGIN ...===== block found in ${logFile}`);
  process.exit(1);
}
for (const b of blocks) {
  const json = gunzipSync(Buffer.from(b.base64, 'base64')).toString('utf8');
  const doc = JSON.parse(json);
  const dest = blocks.length === 1 ? outFile : outFile.replace(/(\.json)?$/, `-${b.dataset}.json`);
  writeFileSync(dest, json);
  console.error(`[extract] ${b.dataset}: ${doc.songsIncluded ?? doc.songs?.length} songs (${(json.length / 1048576).toFixed(1)} MB JSON) -> ${dest}`);
  console.error(`[extract]   ${doc.attribution ?? ''}`);
}
