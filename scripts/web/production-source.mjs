import { execFileSync } from 'node:child_process';

const { VERCEL, VERCEL_ENV, VERCEL_TARGET_ENV, VERCEL_GIT_COMMIT_SHA,
  FLEXEXA_VERIFIED_PRODUCTION_SHA } = process.env;
const production = VERCEL_ENV === 'production' || VERCEL_TARGET_ENV === 'production';
const unknownVercelTarget = VERCEL === '1' && !VERCEL_ENV && !VERCEL_TARGET_ENV;
const hash = /^[a-f0-9]{40}$/;
let approved = false;
if (production && hash.test(FLEXEXA_VERIFIED_PRODUCTION_SHA ?? '')
  && VERCEL_GIT_COMMIT_SHA === FLEXEXA_VERIFIED_PRODUCTION_SHA) {
  try {
    approved = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() === FLEXEXA_VERIFIED_PRODUCTION_SHA;
  } catch {
    // A Git-connected production build needs a verifiable checkout.
  }
}

const mayBuild = !unknownVercelTarget && (!production || approved);
if (!mayBuild) console.error('Flexexa production build requires an explicitly verified Git revision.');
// Vercel's Ignored Build Step uses exit 0 to skip the build.
process.exitCode = process.argv[2] === '--ignore' ? Number(mayBuild) : Number(!mayBuild);
