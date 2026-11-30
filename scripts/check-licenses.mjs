#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Licence gate for Guitar Zero.
//
// Guitar Zero is distributed under AGPL-3.0-or-later. Everything that ends up in
// the shipped bundle (production dependencies) must carry a licence we can
// redistribute under the AGPL. Development dependencies (build/test tooling) are
// never shipped in `dist/`, so they get a slightly wider allowlist, but must still
// be open-source: proprietary, "UNLICENSED", unknown or non-commercial licences
// always fail.
//
// SPDX expressions are evaluated properly:
//   "(MIT OR Apache-2.0)"  passes if ANY branch is allowed
//   "(MIT AND CC-BY-3.0)"  passes only if ALL parts are allowed
//   "GPL-3.0 WITH x"       the exception is ignored; the base licence is checked
// Legacy `licenses: [...]` arrays are treated as OR (dual licensing).
// A trailing "*" means license-checker guessed the licence from a LICENSE file;
// it is checked like the real id but reported as a warning.
//
// Usage: node scripts/check-licenses.mjs [--verbose]
// Exit code 1 if any package is not allowed.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init } from 'license-checker-rseidelsohn';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERBOSE = process.argv.includes('--verbose');
const self = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const SELF_ID = `${self.name}@${self.version}`;

/** Licences compatible with distributing the combined work under AGPL-3.0. */
const PRODUCTION_ALLOW = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'MPL-2.0',
  'OFL-1.1',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Python-2.0',
  'BlueOak-1.0.0',
  'AGPL-3.0',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
  'LGPL-3.0',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'GPL-3.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
]);

/** Tooling only (not shipped): production list plus other open, permissive licences. */
const DEVELOPMENT_ALLOW = new Set([
  ...PRODUCTION_ALLOW,
  'MIT-0',
  'CC-BY-3.0', // spdx-exceptions / spdx-ranges data files (used by eslint tooling)
  'Zlib',
  'Artistic-2.0',
  'LGPL-2.1',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
]);

// ---------------------------------------------------------------- SPDX parsing

function tokenize(expr) {
  return expr
    .replace(/\(/g, ' ( ')
    .replace(/\)/g, ' ) ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** Recursive-descent parser. Precedence: WITH > AND > OR. Returns an AST. */
function parse(expr) {
  const tokens = tokenize(expr);
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];

  function parseOr() {
    let node = parseAnd();
    while (peek() && peek().toUpperCase() === 'OR') {
      next();
      node = { op: 'OR', left: node, right: parseAnd() };
    }
    return node;
  }
  function parseAnd() {
    let node = parseWith();
    while (peek() && peek().toUpperCase() === 'AND') {
      next();
      node = { op: 'AND', left: node, right: parseWith() };
    }
    return node;
  }
  function parseWith() {
    const node = parseAtom();
    if (peek() && peek().toUpperCase() === 'WITH') {
      next();
      next(); // exception id: does not restrict, ignore
    }
    return node;
  }
  function parseAtom() {
    const t = next();
    if (t === undefined) throw new Error(`unexpected end of expression "${expr}"`);
    if (t === '(') {
      const node = parseOr();
      if (next() !== ')') throw new Error(`missing ")" in "${expr}"`);
      return node;
    }
    if (t === ')') throw new Error(`unexpected ")" in "${expr}"`);
    return { id: t };
  }

  const ast = parseOr();
  if (i < tokens.length) throw new Error(`trailing tokens in "${expr}"`);
  return ast;
}

/** Normalise one licence id: drop guess marker and "+", map legacy "GPL-3.0+" etc. */
function normaliseId(raw) {
  let id = raw.replace(/\*$/, '');
  if (id.endsWith('+')) id = `${id.slice(0, -1)}-or-later`;
  return id;
}

function evaluate(node, allow) {
  if (node.op === 'OR') return evaluate(node.left, allow) || evaluate(node.right, allow);
  if (node.op === 'AND') return evaluate(node.left, allow) && evaluate(node.right, allow);
  return allow.has(normaliseId(node.id));
}

/** @returns {{ok: boolean, guessed: boolean, expr: string, error?: string}} */
function check(licenses, allow) {
  const list = Array.isArray(licenses) ? licenses : [licenses ?? 'UNKNOWN'];
  const expr = list.length > 1 ? list.map((l) => `(${l})`).join(' OR ') : String(list[0]);
  const guessed = /\*/.test(expr);
  try {
    return { ok: evaluate(parse(expr), allow), guessed, expr };
  } catch (e) {
    return { ok: false, guessed, expr, error: e.message };
  }
}

// ---------------------------------------------------------------- scanning

function scan(mode) {
  return new Promise((res, rej) => {
    init({ start: ROOT, [mode]: true }, (err, ret) => (err ? rej(err) : res(ret)));
  });
}

async function run(mode, allow) {
  const result = await scan(mode);
  const rows = Object.entries(result)
    .filter(([id]) => id !== SELF_ID)
    .map(([id, info]) => ({ id, info, ...check(info.licenses, allow) }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const failed = rows.filter((r) => !r.ok);
  const guessed = rows.filter((r) => r.ok && r.guessed);
  const counts = {};
  for (const r of rows) counts[r.expr] = (counts[r.expr] ?? 0) + 1;

  console.log(`\n== ${mode} dependencies: ${rows.length} packages`);
  for (const [lic, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`   ${String(n).padStart(4)}  ${lic}`);
  }
  if (VERBOSE) for (const r of rows) console.log(`   ${r.ok ? 'ok  ' : 'FAIL'}  ${r.id}  ${r.expr}`);
  for (const r of guessed) {
    console.log(`   WARN  ${r.id}: licence "${r.expr}" was guessed from files; verify manually`);
  }
  for (const r of failed) {
    const where = r.info.repository || r.info.path?.replace(ROOT, '.') || '';
    console.log(`   FAIL  ${r.id}: "${r.expr}"${r.error ? ` (${r.error})` : ''}  ${where}`);
  }
  if (failed.length === 0) console.log(`   PASS  all ${mode} licences allowed`);
  return failed.length;
}

const failures = (await run('production', PRODUCTION_ALLOW)) + (await run('development', DEVELOPMENT_ALLOW));

if (failures > 0) {
  console.error(
    `\n${failures} package(s) have licences not on the allowlist.\n` +
      'Replace the dependency, or (only if the licence is genuinely AGPL-compatible)\n' +
      'add it to the allowlist in scripts/check-licenses.mjs and document it in THIRD_PARTY_NOTICES.md.',
  );
  process.exit(1);
}
console.log('\nLicence check passed.');
