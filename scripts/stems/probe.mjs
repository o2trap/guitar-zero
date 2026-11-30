#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Diagnostics for a stem-separation ONNX file with onnxruntime-node (installed by the CI workflow
 * with `npm i --no-save onnxruntime-node`): prints input/output names + metadata, then runs one
 * segment of quiet noise through it and prints output dims and the run time.
 *
 * Usage: node scripts/stems/probe.mjs model.onnx [more.onnx ...]
 */
import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';

const ort = await import('onnxruntime-node');

async function sha256(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

for (const path of process.argv.slice(2)) {
  console.log(`\n=== ${path}`);
  console.log(`bytes: ${statSync(path).size}  sha256: ${await sha256(path)}`);
  let t0 = performance.now();
  const session = await ort.InferenceSession.create(path, { executionProviders: ['cpu'] });
  console.log(`session created in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  console.log('inputNames:', session.inputNames, 'outputNames:', session.outputNames);
  console.log('inputMetadata:', JSON.stringify(session.inputMetadata));
  console.log('outputMetadata:', JSON.stringify(session.outputMetadata));
  const meta = session.inputMetadata?.[0];
  const dims = meta?.shape?.map((d) => (typeof d === 'number' && d > 0 ? d : 1)) ?? [1, 2, 343980];
  const n = dims.reduce((a, b) => a * b, 1);
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = 0.05 * Math.sin(i * 0.031) + 0.01 * (Math.random() - 0.5);
  const type = meta?.type ?? 'float32';
  if (type !== 'float32') {
    console.log(`input type ${type}: skipping run`);
    continue;
  }
  t0 = performance.now();
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, dims) });
  const ms = performance.now() - t0;
  for (const [k, v] of Object.entries(out)) {
    let sumsq = 0;
    for (let i = 0; i < v.data.length; i++) sumsq += v.data[i] * v.data[i];
    console.log(`output ${k}: type=${v.type} dims=${JSON.stringify(v.dims)} rms=${Math.sqrt(sumsq / v.data.length).toExponential(3)}`);
  }
  console.log(`one segment (${dims.join('x')}) in ${(ms / 1000).toFixed(2)} s on CPU (native, default threads)`);
  await session.release();
}
