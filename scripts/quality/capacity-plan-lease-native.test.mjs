import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const runtimeRole = { role: 'charging_worker', login: 'capacity_lease_test_worker', rls: true, bypass: false };
const workerFile = new URL('./test-support/plan-lease-native-worker.mjs', import.meta.url);
const send = (worker, data) => new Promise((done, fail) => worker.send(data, error => error ? fail(error) : done()));

async function withWorker(fixture, pause, run) {
  const detached = process.platform !== 'win32';
  const child = fork(workerFile, { detached, execArgv: [], env: { PATH: process.env.PATH },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = new Promise(resolveExit => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
    child.once('error', () => resolveExit({ spawnError: true }));
  });
  const receive = async type => {
    const [message] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(10_000) }),
      exited.then(() => assert.fail('Worker exited before sending ' + type)),
    ]);
    assert.equal(message.type, type);
    assert.deepEqual(message.role, runtimeRole);
    return message;
  };
  try {
    const [first] = await Promise.all([receive(pause ? 'claimed' : 'outcome'), send(child, { ...fixture, pause })]);
    return await run(child, first, receive, exited);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (detached && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      } else child.kill('SIGKILL');
    }
    await exited;
  }
}

test('native planning lease takeover after a worker stops before solving', {
  skip: !process.env.TEST_DATABASE_URL && 'Requires a disposable local PostgreSQL cluster',
  timeout: 30_000,
}, async t => {
  assert.ok(process.env.CAPACITY_CHARGING_CHECKOUT, 'Set CAPACITY_CHARGING_CHECKOUT to the local charging repo');
  const checkout = resolve(process.env.CAPACITY_CHARGING_CHECKOUT);
  const load = file => import(pathToFileURL(join(checkout, file)).href);
  const { requireIsolatedDatabase } = await load('web/scripts/stack-db-guard.mjs');
  const target = requireIsolatedDatabase(process.env.TEST_DATABASE_URL);
  const { createEnergyStack } = await load('test/support/energy-stack.mjs');
  process.chdir(checkout); // The existing fixture replays migrations from its current checkout.
  const stack = await createEnergyStack({ databaseUrl: target.href, now: Date.now() });
  try {
    const password = randomUUID();
    await stack.pg.query(`CREATE ROLE capacity_lease_test_worker LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${password}';
      GRANT charging_worker TO capacity_lease_test_worker`);
    target.username = runtimeRole.login;
    target.password = password;
    const fixture = { checkout, connection: target.href, python: process.env.CAPACITY_SOLVER_PYTHON ?? 'python3' };

    const owner = await stack.customer('lease takeover');
    const vehicle = await stack.car(owner);
    const path = '/v1/accounts/' + owner.account + '/energy-plans';
    const body = { series: 'lease-takeover', priceBasis: 'including_vat',
      startsAt: new Date(Math.ceil(Date.now() / 900_000) * 900_000).toISOString(),
      problem: { slots: [{ available_wh: 1000, price_sek_per_kwh: 2 }, { available_wh: 1000, price_sek_per_kwh: 1 }],
        assets: [{ id: vehicle, required_wh: 1000, max_wh_per_slot: 1000, first_slot: 0, end_slot: 2, priority: 1, mode: 'smart' }] } };
    const submit = () => stack.request(owner, path, { method: 'POST', body, key: 'lease-test-submit' });
    const accepted = await submit();
    assert.equal(accepted.status, 202);
    const id = accepted.body.id;
    const snapshot = async () => {
      const { rows: [row] } = await stack.pg.query(`
        SELECT id, state, attempts, lease_token, leased_until, leased_until > clock_timestamp() AS lease_active,
          expires_at, result, failure_code,
          (SELECT count(*)::int FROM charging_subscription.fleet_plan_jobs WHERE account_id=$2) AS account_jobs
        FROM charging_subscription.fleet_plan_jobs WHERE id=$1
      `, [id, owner.account]);
      assert.equal(row?.account_jobs, 1);
      return row;
    };
    const verifyIdle = async () => await withWorker(fixture, false, async (_child, report, _receive, exited) => {
      assert.deepEqual(report.result, { status: 'idle' });
      assert.equal(report.solves, 0);
      assert.deepEqual(await exited, { code: 0, signal: null });
    });

    const queued = await snapshot();
    assert.deepEqual([queued.state, queued.attempts, queued.lease_token, queued.result], ['queued', 0, null, null]);
    const firstClaim = await withWorker(fixture, true, async (child, _report, _receive, exited) => {
      const claimed = await snapshot();
      assert.deepEqual([claimed.state, claimed.attempts, claimed.lease_active, claimed.result], ['running', 1, true, null]);
      assert.ok(claimed.lease_token);
      // The solver callback has paused before invoking the solver or reaching the result transaction.
      assert.equal(child.kill('SIGKILL'), true);
      assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });
      return claimed;
    });
    assert.deepEqual(await snapshot(), firstClaim);
    const interrupted = await stack.request(owner, path + '/' + id);
    assert.deepEqual([interrupted.status, interrupted.body.status, interrupted.body.result], [200, 'running', null]);
    await verifyIdle();
    assert.deepEqual(await snapshot(), firstClaim);

    // Synthetic expiry touches only the first lease on this disposable job.
    const shifted = await stack.pg.query(`UPDATE charging_subscription.fleet_plan_jobs
      SET leased_until=clock_timestamp()-interval '1 second'
      WHERE id=$1 AND account_id=$2 AND state='running' AND attempts=1 AND lease_token=$3
        AND leased_until>clock_timestamp() AND expires_at>clock_timestamp() AND result IS NULL
      RETURNING leased_until < clock_timestamp() AS expired`, [id, owner.account, firstClaim.lease_token]);
    assert.deepEqual(shifted.rows, [{ expired: true }]);
    let replacementToken;
    await withWorker(fixture, true, async (child, _report, receive, exited) => {
      const reclaimed = await snapshot();
      assert.deepEqual([reclaimed.state, reclaimed.attempts, reclaimed.lease_active, reclaimed.result],
        ['running', 2, true, null]);
      assert.deepEqual(reclaimed.expires_at, queued.expires_at);
      assert.ok(reclaimed.lease_token);
      assert.notEqual(reclaimed.lease_token, firstClaim.lease_token);
      replacementToken = reclaimed.lease_token;
      const [report] = await Promise.all([receive('outcome'), send(child, 'solve')]);
      assert.deepEqual(report.result, { id, status: 'completed' });
      assert.equal(report.solves, 1);
      assert.deepEqual(await exited, { code: 0, signal: null });
    });
    const completed = await snapshot();
    assert.deepEqual([completed.state, completed.attempts, completed.lease_token, completed.leased_until, completed.failure_code],
      ['completed', 2, replacementToken, null, null]);
    assert.deepEqual(completed.expires_at, queued.expires_at);
    assert.deepEqual(completed.result.allocations, [{ asset_id: vehicle, slot: 1, wh: 1000 }]);
    assert.equal(completed.result.execution, 'not_dispatched');
    const visible = await stack.request(owner, path + '/' + id);
    assert.deepEqual([visible.status, visible.body.status, visible.body.result], [200, 'completed', completed.result]);
    assert.deepEqual(await submit(), accepted);
    await verifyIdle();
    assert.deepEqual(await snapshot(), completed);
    t.diagnostic(JSON.stringify({ leaseExpiry: 'synthetic_timestamp_for_one_fixture', workerInterrupted: 'SIGKILL',
      attemptsBeforeRecovery: 1, attemptsAfterRecovery: 2, previousResult: null, replacementLease: true,
      solved: 1, accountJobs: completed.account_jobs, recoveredWh: 1000, workerAfterRecovery: 'idle' }));
  } finally {
    await stack.close();
  }
});
