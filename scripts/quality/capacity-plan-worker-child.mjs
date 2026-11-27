import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [fixture] = await once(process, 'message');
const target = new URL(fixture.connection);
assert.equal(target.protocol, 'postgres:');
assert.equal(target.hostname, '127.0.0.1');
assert.ok(target.port && !target.search && !target.hash, 'Worker rehearsals require the isolated fixture endpoint');
assert.equal(target.username, 'capacity_plan_restart');
assert.match(target.pathname, /^\/capacity_(concentrated|distributed)$/u);
const load = path => import(pathToFileURL(join(fixture.checkout, path)).href);
const { Database, postgresPool } = await load('src/db.mjs');
const { runFleetPlanJob, solveFleet } = await load('src/fleet-plan-worker.mjs');
const pool = postgresPool(target.href);
pool.options.max = 1;
const db = new Database(pool);

try {
  const role = await db.transaction('worker', async c => (await c.query(`
    SELECT current_user AS role, session_user AS login,
      row_security_active('charging_subscription.fleet_plan_jobs') AS rls,
      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=session_user) AS bypass
  `)).rows[0]);
  const result = await runFleetPlanJob(db, { solve: async (problem, options) => {
    if (fixture.loseAcknowledgement || fixture.pauseAfterClaim) {
      const continuation = once(process, 'message');
      process.send({ type: 'leased', role });
      const [message] = await continuation;
      assert.equal(message, 'continue');
    }
    return solveFleet(problem, { ...options, python: fixture.python });
  } });
  if (fixture.loseAcknowledgement) {
    assert.equal(result.status, 'completed');
    // The commit is visible in PostgreSQL, but this process supplies no completion acknowledgement.
    await once(process, 'disconnect');
  } else {
    process.send({ type: 'outcome', result, role });
  }
} finally {
  await pool.end();
  if (process.connected) process.disconnect();
}
