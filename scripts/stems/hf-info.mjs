#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Prints Hugging Face metadata for candidate stem-separation model repos: the current commit,
 * every file with its size and LFS sha256, and the first lines of the model card. Informative
 * only (used by .github/workflows/stems-smoke.yml to pin a revision); never fails the job.
 *
 * Usage: node scripts/stems/hf-info.mjs [--download <dir>] [owner/repo ...]
 * --download also fetches every .onnx / .onnx.data file of at most 400 MB (diagnostics).
 */
const argv = process.argv.slice(2);
const dlIdx = argv.indexOf('--download');
const downloadDir = dlIdx >= 0 ? argv.splice(dlIdx, 2)[1] : null;
const repos = argv;
if (repos.length === 0) repos.push('kramp/htdemucs-6s-webgpu-onnx', 'StemSplitio/htdemucs-6s-onnx');

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'stems-smoke-ci' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function download(repo, info) {
  const { mkdirSync, createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  const { Readable } = await import('node:stream');
  for (const s of info.siblings ?? []) {
    if (!/\.onnx(\.data)?$/.test(s.rfilename) || (s.size ?? 0) > 400e6) continue;
    const dir = `${downloadDir}/${repo.replace('/', '__')}`;
    mkdirSync(dir, { recursive: true });
    const url = `https://huggingface.co/${repo}/resolve/${info.sha}/${s.rfilename}`;
    const t0 = Date.now();
    const res = await fetch(url);
    if (!res.ok) {
      console.log(`  download ${url}: HTTP ${res.status}`);
      continue;
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${dir}/${s.rfilename.replace(/\//g, '__')}`));
    console.log(`  downloaded ${s.rfilename} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}

for (const repo of repos) {
  console.log(`\n=== ${repo}`);
  try {
    const info = await getJson(`https://huggingface.co/api/models/${repo}?blobs=true`);
    console.log(`sha: ${info.sha}`);
    const lic = (info.tags ?? []).filter((t) => t.startsWith('license')).join(',') || '(none)';
    console.log(`lastModified: ${info.lastModified}  license tag: ${lic}`);
    console.log(`cardData: ${JSON.stringify(info.cardData ?? null)}`);
    for (const s of info.siblings ?? []) {
      console.log(`  ${s.rfilename}  size=${s.size ?? '?'}  lfs.sha256=${s.lfs?.sha256 ?? '-'}`);
    }
    if (downloadDir) await download(repo, info);
  } catch (e) {
    console.log(`metadata unavailable: ${e.message}`);
  }
  try {
    const res = await fetch(`https://huggingface.co/${repo}/raw/main/README.md`);
    if (res.ok) {
      const text = await res.text();
      console.log('--- README.md (first 200 lines)');
      console.log(text.split('\n').slice(0, 200).join('\n'));
    } else console.log(`README: HTTP ${res.status}`);
  } catch (e) {
    console.log(`README unavailable: ${e.message}`);
  }
}
