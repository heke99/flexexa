import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const gate = fileURLToPath(new URL('./production-source.mjs', import.meta.url));
const current = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).trim();
const olderSource = 'a'.repeat(40);
const production = { VERCEL: '1', VERCEL_ENV: 'production' };
const approved = { VERCEL_GIT_COMMIT_SHA: current, FLEXEXA_VERIFIED_PRODUCTION_SHA: current };

function assertBuildPolicy(env, allowed) {
  for (const ignore of [false, true]) {
    const result = spawnSync(process.execPath, [gate, ...(ignore ? ['--ignore'] : [])], { env: { PATH: process.env.PATH, ...env } });
    assert.equal(result.status, Number(ignore ? allowed : !allowed), result.stderr?.toString());
  }
}

test('only the approved checkout can build in production', () => {
  assertBuildPolicy({ ...production, ...approved }, true);
  assertBuildPolicy({ ...production, VERCEL_GIT_COMMIT_SHA: current }, false);
  assertBuildPolicy({ ...production, ...approved, FLEXEXA_VERIFIED_PRODUCTION_SHA: olderSource }, false);
  assertBuildPolicy({ ...production, VERCEL_GIT_COMMIT_SHA: olderSource, FLEXEXA_VERIFIED_PRODUCTION_SHA: olderSource }, false);
  assertBuildPolicy({ VERCEL_TARGET_ENV: 'production' }, false);
  assertBuildPolicy({ VERCEL: '1' }, false);
});

test('preview and local builds remain available', () => {
  assertBuildPolicy({ VERCEL: '1', VERCEL_ENV: 'preview' }, true);
  assertBuildPolicy({}, true);
});
