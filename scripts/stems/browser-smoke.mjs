#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * End-to-end check of the BROWSER path in headless Chrome: builds scripts/stems/browser/ with Vite
 * (same worker/bundling settings as the app), serves it WITHOUT COOP/COEP headers (like
 * production, so no SharedArrayBuffer), and runs separateBacking() through the real module Worker
 * and onnxruntime-web, plus an abort test and encodeBacking() (WebCodecs Opus/Ogg, decoded back).
 *
 * Usage: node scripts/stems/browser-smoke.mjs <model.onnx> [--backend wasm|webgpu] [--seconds 10]
 *          [--chrome /usr/bin/google-chrome] [--timeout 900] [--compare]
 * --compare: only run the same audio through WASM and through --backend and report how close the
 *   results are (for WebGPU on SwiftShader, where every segment takes minutes).
 * Needs puppeteer-core (CI: `npm i --no-save puppeteer-core`) and a Chrome binary.
 * WebGPU in headless Chrome without a GPU uses SwiftShader (slow; informative only).
 */
import { createReadStream, existsSync, mkdtempSync, statSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const option = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const backend = option('--backend', 'wasm');
const seconds = Number(option('--seconds', '10'));
const chrome = option('--chrome', process.env.CHROME_PATH || '/usr/bin/google-chrome');
const timeoutSec = Number(option('--timeout', '900'));
const compareOnly = argv.includes('--compare');
if (compareOnly) argv.splice(argv.indexOf('--compare'), 1);
const modelPath = argv[0];
if (!modelPath || !existsSync(modelPath)) {
  console.error('usage: node scripts/stems/browser-smoke.mjs <model.onnx> [--backend wasm|webgpu] [--seconds 10]');
  process.exit(2);
}

const outDir = mkdtempSync(join(tmpdir(), 'stems-browser-'));
await build({
  root: resolve(root, 'scripts/stems/browser'),
  configFile: false,
  logLevel: 'warn',
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', outDir, emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { fs: { allow: [root] } },
});

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream' };
const requests = [];
const http = createHttpServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  requests.push(url.pathname);
  const file = url.pathname === '/model.onnx' ? resolve(modelPath) : join(outDir, normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(outDir) && file !== resolve(modelPath)) return void res.writeHead(403).end();
  if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
  // Deliberately no COOP/COEP: production (vercel.json) is not cross-origin isolated.
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size });
  createReadStream(file).pipe(res);
});
await new Promise((r) => http.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${http.address().port}`;

const puppeteer = await import('puppeteer-core');
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: timeoutSec * 1000,
  args: [
    '--no-sandbox',
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan',
    '--use-vulkan=swiftshader',
    '--use-webgpu-adapter=swiftshader',
    '--disable-vulkan-surface',
    '--js-flags=--max-old-space-size=4096',
  ],
});
let failed = false;
const fail = (msg) => {
  console.log(`FAIL: ${msg}`);
  failed = true;
};
try {
  const page = await browser.newPage();
  page.on('console', (m) => console.log(`  [page ${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => console.log(`  [page error] ${e.message}`));
  await page.goto(`${origin}/index.html`);
  await page.waitForFunction(() => document.title === 'ready', { timeout: 30000 });
  const iso = await page.evaluate(() => ({ crossOriginIsolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer !== 'undefined', gpu: 'gpu' in navigator }));
  console.log(`page: ${JSON.stringify(iso)}`);
  const support = await page.evaluate(() => window.stems.support());
  console.log(`getStemSupport(): ${JSON.stringify(support)}`);

  const modelUrl = `${origin}/model.onnx`;
  if (compareOnly) {
    const c = await page.evaluate((u, b, s) => window.stems.compare(u, b, s), modelUrl, backend, seconds);
    console.log(`compare wasm vs ${backend}: ${JSON.stringify(c)}`);
    const used = c.statuses.find((s) => s.stage === 'separating')?.backend;
    if (used !== backend) fail(`ran on ${used}, requested ${backend}`);
    if (!(c.snrDb > 30)) fail(`${backend} and wasm results differ (SNR ${c.snrDb.toFixed(1)} dB)`);
  }
  for (const sr of compareOnly ? [] : [44100, 48000]) {
    const r = await page.evaluate((u, b, s, rate) => window.stems.separate(u, b, s, rate), modelUrl, backend, sr === 44100 ? seconds : 4, sr);
    console.log(`separateBacking(${backend}, ${sr} Hz): ${JSON.stringify(r)}`);
    const want = sr === 44100 ? r.inputLength : Math.round((r.inputLength * 44100) / sr);
    if (r.outputLength !== want) fail(`output length ${r.outputLength}, expected ${want}`);
    if (r.outputRate !== 44100) fail('output is not 44.1 kHz');
    const used = r.statuses.find((s) => s.stage === 'separating')?.backend;
    if (used !== backend) fail(`ran on ${used}, requested ${backend}${r.statuses.map((s) => s.note).filter(Boolean).join(' ')}`);
    if (!r.callerBufferIntact) fail('caller buffer was detached');
    if (!(r.rmsBacking > 0)) fail('silent backing');
    if (r.lastProgress?.done !== r.lastProgress?.total) fail('progress did not reach the end');
  }
  if (!compareOnly) {
    const ab = await page.evaluate((u, b) => window.stems.abortTest(u, b), modelUrl, backend);
    console.log(`abort: ${JSON.stringify(ab)}`);
    if (!ab.aborted) fail('abort did not reject with AbortError');
    const enc = await page.evaluate(() => window.stems.encode());
    console.log(`encodeBacking: ${JSON.stringify(enc)}`);
    if (Math.abs(enc.decodedSeconds - 3) > 0.01) fail(`encoded backing decodes to ${enc.decodedSeconds} s, expected 3 s`);
    if (Math.abs(enc.lagSamples48k) > 2) fail(`encoded backing is offset by ${enc.lagSamples48k} samples`);
    const wasmFiles = requests.filter((p) => p.endsWith('.wasm'));
    console.log(`wasm fetched from the app origin: ${wasmFiles.join(', ') || '(none)'}`);
    if (wasmFiles.length === 0) fail('onnxruntime-web .wasm was not loaded from the app origin');
  }
} catch (e) {
  fail(e?.stack || String(e));
} finally {
  await browser.close();
  http.close();
}
console.log(failed ? 'BROWSER SMOKE FAILED' : 'BROWSER SMOKE PASSED');
process.exit(failed ? 1 : 0);
