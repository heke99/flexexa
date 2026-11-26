import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [fixture] = await once(process, 'message');
const load = file => import(pathToFileURL(join(fixture.checkout, file)).href);
const { requireIsolatedDatabase } = await load('web/scripts/stack-db-guard.mjs');
const target = requireIsolatedDatabase(fixture.connection);
assert.equal(target.username, 'capacity_lease_test_worker');
const { Database, postgresPool } = await load('src/db.mjs');
const { runFleetPlanJob, solveFleet } = await load('src/fleet-plan-worker.mjs');
const pool = postgresPool(target.href);
pool.options.max = 1;
let solves = 0;

try {
  const db = new Database(pool);
  const role = await db.transaction('worker', async c => (await c.query(`
    SELECT current_user AS role, session_user AS login,
      row_security_active('charging_subscription.fleet_plan_jobs') AS rls,
      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=session_user) AS bypass
  `)).rows[0]);
  const result = await runFleetPlanJob(db, { solve: async (problem, options) => {
    if (fixture.pause) {
      const resume = once(process, 'message');
      process.send({ type: 'claimed', role });
      const [message] = await resume;
      assert.equal(message, 'solve');
    }
    solves += 1;
    return solveFleet(problem, { ...options, python: fixture.python });
  } });
  process.send({ type: 'outcome', result, solves, role });
} finally {
  await pool.end();
  if (process.connected) process.disconnect();
}
