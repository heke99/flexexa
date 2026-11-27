import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const workerRole = { role: 'charging_worker', login: 'capacity_plan_restart', rls: true, bypass: false };
const milliseconds = started => Math.round(performance.now() - started);

async function withWorker(run) {
  const detached = process.platform !== 'win32';
  const child = fork(new URL('./capacity-plan-worker-child.mjs', import.meta.url), {
    detached, execArgv: [], env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', () => resolve({ spawnError: true }));
  });
  try {
    return await run(child, exited);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      // A stopped rehearsal may still have a solver subprocess that must be reaped.
      if (detached && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      } else child.kill('SIGKILL');
    }
    await exited;
  }
}

function send(child, data) {
  return new Promise((resolve, reject) => child.send(data, error => error ? reject(error) : resolve()));
}

async function startWorker(child, exited, fixture, type, signal) {
  const message = once(child, 'message', { signal }).then(([payload]) => payload);
  const outcome = Promise.race([message, exited.then(() => assert.fail('Planning worker exited without its expected message'))]);
  const [payload] = await Promise.all([outcome, send(child, fixture)]);
  assert.equal(payload.type, type);
  assert.deepEqual(payload.role, workerRole);
  return payload;
}

async function jobSnapshot(pool, id) {
  const { rows: [job] } = await pool.query(`
    SELECT account_id, expires_at, state, attempts, lease_token, leased_until IS NOT NULL AS has_lease,
      leased_until > now() AS lease_active, result,
      (SELECT count(*)::int FROM charging_subscription.fleet_plan_jobs other
        WHERE other.account_id = job.account_id AND other.series = job.series) AS series_rows
    FROM charging_subscription.fleet_plan_jobs job WHERE id = $1
  `, [id]);
  assert.ok(job?.series_rows >= 1);
  return job;
}

export async function prepareCapacityPlanWorkerRehearsals({ pool, checkout, python }) {
  const target = new URL(pool.options.connectionString);
  assert.equal(target.protocol, 'postgres:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.ok(target.port && !target.search && !target.hash, 'Worker rehearsals require the isolated fixture endpoint');
  assert.match(target.pathname, /^\/capacity_(concentrated|distributed)$/u);
  const password = randomUUID();
  await pool.query(`CREATE ROLE capacity_plan_restart LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${password}';
    GRANT charging_worker TO capacity_plan_restart`);
  target.username = workerRole.login;
  target.password = password;
  const fixture = { connection: target.href, checkout, python };
  async function outcome(expected, signal) {
    await withWorker(async (child, exited) => {
      const { result } = await startWorker(child, exited, fixture, 'outcome', signal);
      assert.deepEqual(result, expected);
      assert.deepEqual(await exited, { code: 0, signal: null });
    });
  }
  async function lostAcknowledgement(id, stopSignal) {
    const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    const initial = await jobSnapshot(pool, id);
    assert.equal(initial.series_rows, 1);
    assert.deepEqual([initial.state, initial.attempts, initial.has_lease, initial.result], ['queued', 0, false, null]);

    const firstStarted = performance.now();
    const completed = await withWorker(async (child, exited) => {
      await startWorker(child, exited, { ...fixture, loseAcknowledgement: true }, 'leased', signal);
      const claimed = await jobSnapshot(pool, id);
      assert.deepEqual([claimed.state, claimed.attempts, claimed.lease_active, claimed.result], ['running', 1, true, null]);
      assert.ok(claimed.lease_token);
      await send(child, 'continue');
      let durable;
      for (;;) {
        signal.throwIfAborted();
        assert.ok(child.exitCode === null && child.signalCode === null);
        durable = await jobSnapshot(pool, id);
        if (durable.state === 'completed') break;
        assert.equal(durable.state, 'running');
        await delay(25, undefined, { signal });
      }
      assert.deepEqual([durable.attempts, durable.has_lease, durable.lease_token], [1, false, claimed.lease_token]);
      assert.ok(durable.result);
      const durableMs = milliseconds(firstStarted);
      assert.equal(child.kill('SIGKILL'), true);
      assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });
      return { snapshot: durable, durableMs };
    });

    signal.throwIfAborted();
    const restartStarted = performance.now();
    await outcome({ status: 'idle' }, signal);
    assert.deepEqual(await jobSnapshot(pool, id), completed.snapshot);
    return { initialState: 'queued', claimedState: 'running', persistedState: 'completed',
      firstWorkerExitSignal: 'SIGKILL', restartedWorkerOutcome: 'idle', attemptsBefore: 0, attemptsAfterRestart: 1,
      seriesRows: 1, claimPreserved: true, resultPreserved: true, workerRole,
      durableMs: completed.durableMs, restartMs: milliseconds(restartStarted), separateWorkerConnectionsMax: 1 };
  }

  async function leaseTakeover(id, stopSignal) {
    const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    const initial = await jobSnapshot(pool, id);
    assert.deepEqual([initial.state, initial.attempts, initial.has_lease, initial.result], ['queued', 0, false, null]);
    const started = performance.now();
    const first = await withWorker(async (child, exited) => {
      await startWorker(child, exited, { ...fixture, pauseAfterClaim: true }, 'leased', signal);
      const claimed = await jobSnapshot(pool, id);
      assert.deepEqual([claimed.state, claimed.attempts, claimed.lease_active, claimed.result], ['running', 1, true, null]);
      assert.ok(claimed.lease_token);
      assert.equal(child.kill('SIGKILL'), true);
      assert.deepEqual(await exited, { code: null, signal: 'SIGKILL' });
      return claimed;
    });
    await outcome({ status: 'idle' }, signal);
    assert.deepEqual(await jobSnapshot(pool, id), first);

    // Move only this killed worker's live lease into the past in the disposable fixture database.
    signal.throwIfAborted();
    const { rows } = await pool.query(`
      UPDATE charging_subscription.fleet_plan_jobs SET leased_until=clock_timestamp()-interval '1 second'
      WHERE id=$1 AND account_id=$2 AND state='running' AND attempts=1 AND lease_token=$3
        AND leased_until>clock_timestamp() AND expires_at>clock_timestamp() AND result IS NULL
      RETURNING leased_until<clock_timestamp() AS expired
    `, [id, first.account_id, first.lease_token]);
    assert.deepEqual(rows, [{ expired: true }]);
    await outcome({ id, status: 'completed' }, signal);
    const recovered = await jobSnapshot(pool, id);
    assert.deepEqual([recovered.state, recovered.attempts, recovered.has_lease, recovered.expires_at],
      ['completed', 2, false, initial.expires_at]);
    assert.equal(recovered.series_rows, initial.series_rows);
    assert.ok(recovered.lease_token && recovered.result);
    assert.notEqual(recovered.lease_token, first.lease_token);
    await outcome({ status: 'idle' }, signal);
    assert.deepEqual(await jobSnapshot(pool, id), recovered);
    return { initialState: 'queued', previousResult: null, firstWorkerExitSignal: 'SIGKILL',
      beforeExpiryOutcome: 'idle', leaseExpiry: 'synthetic_timestamp_for_one_fixture',
      attemptsBeforeRecovery: 1, attemptsAfterRecovery: 2, replacementLease: true,
      workerAfterRecovery: 'idle', seriesRows: recovered.series_rows, workerRole,
      recoveryMs: milliseconds(started), separateWorkerConnectionsMax: 1 };
  }

  return { lostAcknowledgement, leaseTakeover };
}
