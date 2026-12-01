#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Bundling check for the stems Worker: builds a tiny entry that imports src/stems/separate.ts with
 * the app's Vite settings (ES workers) and asserts that
 *   - the Worker is emitted as its own chunk (onnxruntime-web stays out of the main bundle),
 *   - onnxruntime-web's .wasm binary is emitted as an asset of the build (served from the app
 *     origin, no CDN), and the Worker refers to it by a relative URL,
 *   - nothing references a CDN (jsdelivr / unpkg / cdnjs).
 *
 * Usage: node scripts/stems/build-check.mjs [outDir]
 */
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outDir = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), 'stems-build-')));
const tmp = mkdtempSync(join(tmpdir(), 'stems-entry-'));
const entry = join(tmp, 'entry.ts');
writeFileSync(entry, `export { separateStems, separateBacking } from ${JSON.stringify(resolve(root, 'src/stems/separate.ts'))};\n`);

await build({
  root,
  configFile: false,
  logLevel: 'warn',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    outDir,
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: entry, preserveEntrySignatures: 'strict' },
  },
});

const files = readdirSync(join(outDir, 'assets'));
const sizes = Object.fromEntries(files.map((f) => [f, statSync(join(outDir, 'assets', f)).size]));
for (const f of files) console.log(`  assets/${f}  ${(sizes[f] / 1024).toFixed(1)} KiB`);
const wasm = files.filter((f) => f.endsWith('.wasm'));
const worker = files.find((f) => /^stems-worker-.*\.js$/.test(f));
const main = files.filter((f) => f.endsWith('.js') && f !== worker);
const problems = [];
if (!worker) problems.push('no stems-worker chunk emitted');
if (wasm.length === 0) problems.push('no .wasm asset emitted');
if (worker) {
  const src = readFileSync(join(outDir, 'assets', worker), 'utf8');
  for (const w of wasm) if (!src.includes(w)) problems.push(`worker does not reference ${w}`);
  if (/cdn\.jsdelivr|unpkg\.com|cdnjs/.test(src)) problems.push('worker references a CDN');
}
for (const m of main) {
  const src = readFileSync(join(outDir, 'assets', m), 'utf8');
  if (/InferenceSession/.test(src)) problems.push(`onnxruntime-web leaked into ${m}`);
}
if (problems.length) {
  console.error(`BUILD CHECK FAILED:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`BUILD CHECK PASSED: worker ${worker}, wasm ${wasm.join(', ')}`);
