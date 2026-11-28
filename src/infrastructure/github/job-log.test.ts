import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFailure } from './job-log.js';

// Recorte de un log real (PR #6 del repo de prueba, 2026-11-27).
const T = '2026-11-28T02:48:04.1182916Z ';
const W = '/home/runner/work/agent-platform-playground/agent-platform-playground';
const REAL_LOG = [
  `${T}##[group]Run actions/setup-node@v4`,
  `${T}  node-version: 22`,
  `${T}##[endgroup]`,
  `${T}Found in cache @ /opt/hostedtoolcache/node/22.23.5/x64`,
  `${T}##[group]Run node --test`,
  `${T}\u001b[36;1mnode --test\u001b[0m`,
  `${T}shell: /usr/bin/bash -e {0}`,
  `${T}##[endgroup]`,
  `${T}TAP version 13`,
  `${T}# file://${W}/test/divide.test.js:1`,
  `${T}# const assert = require('assert/strict');`,
  `${T}#                ^`,
  `${T}# ReferenceError: require is not defined in ES module scope, you can use import instead`,
  `${T}#     at file://${W}/test/divide.test.js:1:16`,
  `${T}#     at ModuleJob.run (node:internal/modules/esm/module_job:343:25)`,
  `${T}# Subtest: test/divide.test.js`,
  `${T}not ok 1 - test/divide.test.js`,
  `${T}  ---`,
  `${T}  duration_ms: 27.736657`,
  `${T}  error: 'test failed'`,
  `${T}  code: 'ERR_TEST_FAILURE'`,
  `${T}  ...`,
  `${T}# Subtest: sum suma dos números`,
  `${T}ok 2 - sum suma dos números`,
  `${T}# fail 1`,
  `${T}##[error]Process completed with exit code 1.`,
  `${T}Post job cleanup.`,
].join('\n');

test('extrae el error real del paso que fallo, sin el setup', () => {
  const out = extractFailure(REAL_LOG)!;

  assert.match(out, /ReferenceError: require is not defined in ES module scope/);
  assert.match(out, /not ok 1 - test\/divide.test.js/);
  assert.match(out, /test\/divide.test.js:1:16/);
  assert.doesNotMatch(out, /setup-node|hostedtoolcache|node-version/);
});

test('saca ruido: timestamps, ANSI, frames internos, tests que pasaron, rutas del runner', () => {
  const out = extractFailure(REAL_LOG)!;

  assert.doesNotMatch(out, /2026-11-28T/);
  assert.doesNotMatch(out, /\u001b\[/);
  assert.doesNotMatch(out, /node:internal/);
  assert.doesNotMatch(out, /ok 2 - sum/);
  assert.doesNotMatch(out, /duration_ms/);
  assert.doesNotMatch(out, /home\/runner/);
  assert.doesNotMatch(out, /##\[/);
});

test('un log sin error no tiene extracto', () => {
  assert.equal(extractFailure(`${T}##[group]Run node --test\n${T}ok 1 - todo bien`), null);
});

test('un paso que escupe mucho se recorta', () => {
  const ruido = Array.from({ length: 500 }, (_, i) => `${T}Error linea ${i} ${'x'.repeat(20)}`);
  const log = [`${T}##[group]Run npm test`, ...ruido, `${T}##[error]Process completed with exit code 1.`].join('\n');

  const out = extractFailure(log)!;

  assert.ok(out.length <= 1_501);
  assert.ok(out.endsWith('…'));
});
