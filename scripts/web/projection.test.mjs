import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateManifest } from './source-parity.mjs';
import { assertPage, staticAssets, canary } from './http-contract.mjs';
const manifest = JSON.parse(readFileSync('.flexexa/web-projection.json', 'utf8'));
const html = '<html lang="sv"><title>Flexexa — energi i rätt riktning</title><h1>Mer kraft.<br/>Mindre friktion.</h1><p>För bilförare, elbolag och energipartner.</p><script src="/_next/static/chunks/app.js"></script><link href="/_next/static/css/app.css"></html>';
for (const key of ['sourceCommit', 'sourceTree']) test(`rejects invalid ${key}`, () => {
  assert.throws(() => validateManifest({ ...manifest, [key]: 'main' }), /WEB_SOURCE_PARITY_REJECTED/);
});
for (const path of ['../outside', '/tmp/escape', 'a/../b', 'a//b', '.env', 'a/private.key']) test(`rejects unsafe source path ${path}`, () => {
  assert.throws(() => validateManifest({ ...manifest, files: { ...manifest.files, [path]: 'a'.repeat(40) } }), /WEB_SOURCE_PARITY_REJECTED/);
});
test('rejects incomplete projection rather than allowing a new placeholder', () => {
  const broken = structuredClone(manifest); delete broken.files['apps/web/src/app/page.tsx'];
  assert.throws(() => validateManifest(broken), /WEB_SOURCE_PARITY_REJECTED/);
});
test('accepts public shell HTTP contract and deduplicated same-origin assets', () => {
  assertPage(200, 'text/html; charset=utf-8', html);
  assert.equal(staticAssets(html + '<script src="/_next/static/chunks/app.js"></script>').length, 2);
});
for (const [name, status, contentType, body] of [
  ['server failure', 500, 'text/html', html], ['wrong MIME', 200, 'application/json', html],
  ['missing heading', 200, 'text/html', html.replace('<h1>', '<div>')],
  ['wrong language', 200, 'text/html', html.replace('lang="sv"', 'lang="en"')],
  ['secret leak', 200, 'text/html', html + canary],
]) test(`HTTP gate rejects ${name}`, () => assert.throws(() => assertPage(status, contentType, body)));
test('requires real JS/CSS assets and rejects unsafe local paths', () => {
  assert.throws(() => staticAssets('<script src="https://example.com/app.js"></script>'));
  assert.throws(() => staticAssets(html.replace('chunks/app.js', '../app.js')));
});
test('Vercel installs and builds the unified root project', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.equal(config.installCommand, 'corepack pnpm@12.3.4 install --frozen-lockfile --ignore-scripts');
  assert.equal(config.buildCommand, 'node scripts/web/production-source.mjs && corepack pnpm@12.3.4 build');
  assert.equal(config.ignoreCommand, 'node scripts/web/production-source.mjs --ignore');
  assert.equal(config.framework, 'nextjs');
});
