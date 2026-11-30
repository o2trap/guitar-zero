#!/usr/bin/env node
/**
 * Print a feature dump (bench-results/<dataset>-features.json.gz, written by run.mjs with
 * BENCH_DUMP_FEATURES=1) to stdout as base64 between markers, wrapped at 4000 characters:
 *
 *   =====GZ-FEATURES-BEGIN <dataset>=====
 *   <base64 lines>
 *   =====GZ-FEATURES-END=====
 *
 * Usage: node scripts/benchmark/print-features.mjs <dataset> [file]   (default file:
 *        ${BENCH_OUT:-bench-results}/<dataset>-features.json.gz). Decode with extract-features.mjs.
 * Node built-ins only (no Vite), so it also runs in a separate workflow step after a failed run.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [dataset, fileArg] = process.argv.slice(2);
if (!dataset) {
  console.error('usage: print-features.mjs <dataset> [file.json.gz]');
  process.exit(2);
}
const file = fileArg ?? join(process.env.BENCH_OUT || 'bench-results', `${dataset}-features.json.gz`);
if (!existsSync(file)) {
  console.error(`[bench] no feature dump at ${file} (did the benchmark run with BENCH_DUMP_FEATURES=1 and get to the report?)`);
  process.exit(1);
}
const b64 = readFileSync(file).toString('base64');
const WIDTH = 4000;
const out = [`=====GZ-FEATURES-BEGIN ${dataset}=====`];
for (let i = 0; i < b64.length; i += WIDTH) out.push(b64.slice(i, i + WIDTH));
out.push('=====GZ-FEATURES-END=====');
process.stdout.write(out.join('\n') + '\n');
console.error(`[bench] printed ${file}: ${(b64.length / 1048576).toFixed(2)} MB base64 in ${out.length - 2} lines`);
