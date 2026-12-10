import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setImmediate as yieldLoop, setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { enduranceStorageGuard, projectEnduranceStorage } from './capacity-endurance.mjs';
import { capacityIdentity } from './capacity-identity.mjs';
import { httpSamplesMeetThresholds, measureMixedReads, mixedReadRouteContract, plannedMixedReadAttempts } from './capacity-mixed-routes.mjs';
import { capacityTimings } from './capacity-timings.mjs';
import { capacityPeakTimeline } from './capacity-peak-timeline.mjs';
import { capacityHttpProbe } from './capacity-http-profile.mjs';
import { capacityAdmission } from './capacity-admission.mjs';
import { capacityLoadSchedule, capacityTelemetrySchedule, enduranceReconnect, enduranceSegments } from './capacity-load-schedule.mjs';
import { expectedEndurancePlanCoverage, measureEndurancePlans } from './capacity-endurance-plans.mjs';
import { expectedEnduranceReportExports, measureEnduranceReports } from './capacity-endurance-reports.mjs';
import { expectedEnduranceOperatorCdr, measureEnduranceOperatorCdr } from './capacity-endurance-operator-cdr.mjs';
import { prepareEnduranceBilling } from './capacity-endurance-billing.mjs';
import { prepareCapacityPlanWorkerRehearsals } from './capacity-plan-worker-rehearsal.mjs';

const unpack = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));

test('timeline separates partner identity-lock queries from other advisory locks and pool waits', async () => {
  const queries = [];
  const client = {
    async query(sql) { queries.push(sql); },
    release() {},
  };
  const pool = { totalCount: 1, idleCount: 0, waitingCount: 0, async connect() { return client; } };
  const timeline = capacityPeakTimeline(pool, pool, { query: async () => ({ rows: [] }) });
  const probe = capacityHttpProbe(pool, pool, timeline);
  const run = async work => {
    const connection = await probe.pool.connect();
    try { await work(connection); }
    finally { connection.release(); }
  };
  const exclusive = 'SELECT pg_advisory_xact_lock(hashtextextended($1,0))';
  const shared = 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))';
  const unrelated = 'SELECT pg_advisory_xact_lock(hashtextextended($1,3))';
  const argumentsFixture = ['private-test-identity'];
  const partnerEnergy = {
    async vehicles() {
      await run(connection => connection.query(shared, argumentsFixture));
      await run(async connection => {
        await connection.query(exclusive, argumentsFixture);
        await connection.query(unrelated, argumentsFixture);
      });
    },
  };
  const service = { async rate() {}, async page() {} };
  const db = { async transaction(_role, work) { await run(work); } };
  probe.wrap(service, db, partnerEnergy);
  await timeline.start();
  let windows;
  try {
    await db.transaction('worker', connection => connection.query(exclusive, argumentsFixture));
    await partnerEnergy.vehicles();
  } finally {
    windows = await timeline.stop();
  }
  assert.deepEqual(queries, [exclusive, shared, exclusive, unrelated]);
  const counts = {};
  for (const window of windows) {
    for (const [stage, sample] of Object.entries(window.stages)) {
      if (stage.startsWith('partner-vehicles:')) counts[stage] = (counts[stage] ?? 0) + sample.calls;
    }
  }
  assert.deepEqual(counts, {
    'partner-vehicles:pool-wait': 2,
    'partner-vehicles:advisory-lock': 3,
    'partner-vehicles:identity-lock-exclusive': 1,
    'partner-vehicles:identity-lock-shared': 1,
  });
  assert.doesNotMatch(JSON.stringify(windows), /private-test-identity|pg_advisory_xact_lock/u);
});

test('peak telemetry diagnostics distinguish pool and connection failures without reporting messages', async () => {
  const pool = { totalCount: 0, idleCount: 0, waitingCount: 0 };
  const timeline = capacityPeakTimeline(pool, pool, { query: async () => ({ rows: [] }) });
  await timeline.start();
  timeline.telemetryFailure(new Error('timeout exceeded when trying to connect'));
  timeline.telemetryFailure(new Error('timeout exceeded when trying to connect'));
  timeline.telemetryFailure(new Error('Connection terminated due to connection timeout'));
  timeline.telemetryFailure(new Error('Connection terminated unexpectedly'));
  timeline.telemetryFailure({ code: '57014' });
  timeline.telemetryFailure({ code: 'ECONNRESET' });
  timeline.telemetryFailure({ message: 'postgres://fixture:example@localhost/app', code: 'opaque-error' });
  const windows = await timeline.stop();
  assert.deepEqual(windows[0].telemetryFailures, {
    POOL_ACQUIRE_TIMEOUT: 2, CONNECT_TIMEOUT: 1, CONNECTION_TERMINATED: 1,
    SQLSTATE_57014: 1, ECONNRESET: 1, UNCLASSIFIED: 1,
  });
  assert.doesNotMatch(JSON.stringify(windows), /fixture:example|opaque-error/u);
});

test('timeline attributes separate 401 responses to the Auth check that failed', async () => {
  const pool = { totalCount: 0, idleCount: 0, waitingCount: 0 };
  const timeline = capacityPeakTimeline(pool, pool, { query: async () => ({ rows: [] }) });
  const auth = {
    async verify(credential) {
      await yieldLoop();
      if (credential === 'valid') return;
      throw Object.assign(new Error('private-fixture-detail'), {
        status: credential === 'unavailable' ? 503 : 401,
      });
    },
  };
  const listener = createServer(async (request, response) => {
    try {
      await auth.verify(request.headers.authorization);
      if (request.headers['x-flexexa-partner-authorization']) {
        await auth.verify(request.headers['x-flexexa-partner-authorization']);
      }
      response.writeHead(200).end();
    } catch (error) {
      response.writeHead(error.status).end();
    }
  });
  timeline.observeAuth(listener, auth);
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  await timeline.start();
  let windows;
  try {
    const origin = 'http://127.0.0.1:' + listener.address().port;
    const outcomes = await Promise.all([
      fetch(origin, { headers: { authorization: 'expired', 'x-flexexa-partner-authorization': 'valid' } }),
      fetch(origin, { headers: { authorization: 'valid', 'x-flexexa-partner-authorization': 'expired' } }),
      fetch(origin, { headers: { authorization: 'unavailable' } }),
      fetch(origin, { headers: { authorization: 'valid' } }),
    ]);
    assert.deepEqual(outcomes.map(outcome => outcome.status), [401, 401, 503, 200]);
  } finally {
    windows = await timeline.stop();
    await new Promise(resolve => listener.close(resolve));
  }
  const failures = {};
  for (const window of windows) {
    for (const [check, count] of Object.entries(window.authVerificationFailures)) {
      failures[check] = (failures[check] ?? 0) + count;
    }
  }
  assert.deepEqual(failures, { authorization: 1, partnerProof: 1 });
  assert.doesNotMatch(JSON.stringify(windows), /private-fixture-detail|expired/u);
});

test('full endurance readback verifies HTTP and telemetry admission independently of aggregate receipts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'capacity-readback-'));
  const program = fileURLToPath(new URL('./capacity-endurance-readback.mjs', import.meta.url));
  const revision = 'a'.repeat(40);
  const implementationSha256 = 'b'.repeat(64);
  const routeContract = mixedReadRouteContract();
  const routes = counts => routeContract.map(({ key, route, expectedStatus, expectedError }) => {
    const attempts = counts[key];
    return { key, route, expectedStatus, expectedError, attempts, dropped: 0,
      statuses: { [expectedStatus]: attempts }, expectedOutcomes: attempts, unexpectedOutcomes: 0,
      wrongPayload: 0, unauthorizedSuccess: 0,
      ...(expectedError ? { errorCodes: { [expectedError]: attempts } } : { p95Ms: 1, p99Ms: 2 }) };
  });
  const admission = count => ({ planned: count, scheduled: count, admitted: count, finished: count, dropped: 0, unreached: 0 });
  function accountForOneHttpDrop(report) {
    const http = report.readSamples[0];
    const peak = http.admissionByScheduledMinute.find(row => row.phase === 'peak');
    for (const receipt of [peak, http.admissionByPhase.peak]) {
      receipt.dropped += 1;
      receipt.admitted -= 1;
      receipt.finished -= 1;
    }
    http.admitted -= 1;
    http.finished -= 1;
    http.droppedByScheduledMinute[peak.minute] = 1;
    for (const route of [http.routeSamples[0], http.routeSamplesByPhase.peak[0]]) {
      route.dropped += 1;
      route.statuses['200'] -= 1;
      route.expectedOutcomes -= 1;
      route.unexpectedOutcomes += 1;
    }
  }
  function replacePartnerResponses(report, status, code, count) {
    const sample = report.readSamples[0];
    for (const routes of [sample.routeSamples, sample.routeSamplesByPhase.peak]) {
      const partner = routes.find(row => row.key === 'partner');
      partner.statuses['200'] -= count;
      partner.statuses[status] = count;
      partner.errorCodes = { [code]: count };
      partner.expectedOutcomes -= count;
      partner.unexpectedOutcomes += count;
    }
  }
  const telemetrySegments = enduranceSegments(86_400);
  const httpSchedule = capacityLoadSchedule(telemetrySegments, 'apiRequestsPerSecond');
  const attempts = plannedMixedReadAttempts(httpSchedule);
  assert.equal(attempts.total.deep_vehicle_page, 1_208_276);
  assert.equal(attempts.byPhase.peak.deep_vehicle_page, 24_828);
  const telemetryWindows = capacityTelemetrySchedule(telemetrySegments, enduranceReconnect(telemetrySegments)).windows;
  const completed = { cadenceSeconds: 60, planned: 1_440, attempted: 1_440, completed: 1_440, missed: 0,
    unreached: 0, failedStage: null };
  const sources = { normal_observation: 19_734_000, peak_observation: 360_000, reconnect_observation: 12_000 };
  const workerRole = { role: 'charging_worker', login: 'capacity_plan_restart', rls: true, bypass: false };
  const correct = {
    scope: 'local_loopback_native_postgres', phase: 'endurance', scenario: 'concentrated',
    revision, implementationSha256, fixtureVehicles: 12_000, vehicleAccess: { fleetTenants: 1 }, readThresholdsPassed: true,
    endurance: {
      scheduleCompleted: true, reconnect: { additionalEvents: 12_000 },
      startingFreeMiB: 24_000,
      storagePlan: { availableMiB: 24_100, projectedRows: 20_106_003, projectedRelationMiB: 7_805,
        nonTelemetryMiB: 4_096, guardReserveMiB: 512, minimumRequiredMiB: 12_413, shortfallMiB: 0, fitsStorageBudget: true },
      storage: { minimumFreeMiB: 512, minimumObservedMiB: 15_000, largestDropMiB: 80, stopThresholdMiB: 592, stopReason: null },
      planWorkload: { cadenceSeconds: 60, plannedIntervals: 1_440, submitted: 1_440, completed: 1_440,
        missedIntervals: 0, failedStage: null, scheduledComplete: true, allIntervalsCompleted: true,
        matchedCompanies: 1, superseded: 1_439, reconciledVehiclePlans: 34_560, reconciledEnergyWh: 197_856_000,
        admissionP95Ms: 1, workerP95Ms: 2,
        lostAcknowledgement: { initialState: 'queued', claimedState: 'running', persistedState: 'completed',
          firstWorkerExitSignal: 'SIGKILL', restartedWorkerOutcome: 'idle', attemptsBefore: 0, attemptsAfterRestart: 1,
          seriesRows: 1, claimPreserved: true, resultPreserved: true, workerRole,
          durableMs: 1, restartMs: 1, separateWorkerConnectionsMax: 1 },
        leaseTakeover: { initialState: 'queued', previousResult: null, firstWorkerExitSignal: 'SIGKILL',
          beforeExpiryOutcome: 'idle', leaseExpiry: 'synthetic_timestamp_for_one_fixture',
          attemptsBeforeRecovery: 1, attemptsAfterRecovery: 2, replacementLease: true,
          workerAfterRecovery: 'idle', seriesRows: 2, workerRole, recoveryMs: 1, separateWorkerConnectionsMax: 1 } },
      reportWorkload: { ...completed, accepted: 1_440, expectedDenials: 2, observedDenials: 2, allReportsCompleted: true,
        detailPages: 2_880, reconciledRows: 156_960, reconciledEnergyWh: 524_980_800,
        reconciledCostExcludingVatMinor: 27_082_080, p95Ms: 200, latencyMethod: 'bounded_hdr_3_significant_figures' },
      operatorCdrWorkload: { ...completed, originals: 1_440, corrections: 1_440, replays: 1_440, rejected: 4_320,
        documents: 1_440, revisions: 2_880, accounts: 1, currentWh: 8_308_080, currentCostExcludingVatMinor: 229_680,
        historyWh: 16_544_160, historyCostExcludingVatMinor: 463_680, reconciled: true, allImportsCompleted: true },
      billingWorkload: { ...completed, accepted: 2_880, processed: 2_880, denied: 2, failureStates: 1_440, paidStates: 1_440,
        ingress: { role: 'charging_ingress', login: 'capacity_billing_ingress', rls: true, can_insert: true,
          can_read: false, can_change_subscription: false },
        providerRetrievals: 10_080, p95Ms: 180,
        replays: 1_440, inbox: { total: 2_880, processed: 2_880, invalid: 0 }, reconciled: true, allBillingCompleted: true },
    },
    readSamples: [{ scheduledSeconds: 86_400, plannedRequests: 8_760_000, requests: 8_760_000, admitted: 8_760_000,
      finished: 8_760_000, admissionByPhase: { normal: admission(8_580_000), peak: admission(180_000) },
      admissionByScheduledMinute: httpSchedule.windows.map(({ minute, phase, planned }) => ({ minute, phase, ...admission(planned) })),
      droppedByScheduledMinute: {},
      routeSamples: routes(attempts.total),
      routeSamplesByPhase: { normal: routes(attempts.byPhase.normal), peak: routes(attempts.byPhase.peak) } }],
    telemetry: {
      samples: [{ scheduledSeconds: 86_400, planned: 20_106_000, scheduled: 20_106_000,
        admitted: 20_106_000, finished: 20_106_000, committed: 20_106_000, dropped: 0, failures: {},
        allObservationsCommitted: true, committedBySource: sources,
        admissionByScheduledMinute: telemetryWindows.map(({ minute, phase, planned }) => ({ minute, phase, ...admission(planned) })),
        admissionByPhase: { normal: admission(19_734_000), peak: admission(360_000), reconnect: admission(12_000) } }],
      reconciliation: { shadowRows: 12_000, incorrectRows: 0, storedEnergyWh: 724_356_042_000, expectedEnergyWh: 724_356_042_000,
        history: { available: true, observations: 20_106_003, exactReplayDeduplicated: true, lateObservationRetained: true,
          conflictingReplayExcluded: true } },
    },
  };
  async function check(report, change = {}, expectedScenario = 'concentrated', flags = []) {
    const text = JSON.stringify(report) + '\n';
    await writeFile(join(directory, 'native.jsonl'), text);
    await writeFile(join(directory, 'final.json'), JSON.stringify({
      status: 'finished', dockerExit: 0, guardStopReason: null, elapsedSeconds: 86_410,
      reportBytes: Buffer.byteLength(text), ...change,
    }));
    const child = spawnSync(process.execPath, [program, directory, revision, expectedScenario, implementationSha256, ...flags], { encoding: 'utf8' });
    assert.equal(child.stderr, '');
    return { exit: child.status, result: JSON.parse(child.stdout) };
  }
  try {
    const passed = await check(correct);
    assert.equal(passed.exit, 0);
    assert.equal(passed.result.accepted, true);
    assert.deepEqual(passed.result.reportedTelemetryBySource, sources);
    assert.equal(passed.result.reportedImplementationSha256, implementationSha256);
    const changedReport = structuredClone(correct);
    changedReport.endurance.reportWorkload.p95Ms = 201;
    const expectedDigest = createHash('sha256').update(JSON.stringify(correct) + '\n').digest('hex');
    const swapped = await check(changedReport, { reportSha256: expectedDigest });
    t.diagnostic(JSON.stringify({ label: 'same-size replacement report', exit: swapped.exit, accepted: swapped.result.accepted }));
    assert.equal(swapped.exit, 2);
    assert.deepEqual(swapped.result.failures, ['FINAL_REPORT_INTEGRITY']);
    const requireDigest = ['--require-report-sha256'];
    const missingDigest = await check(correct, {}, 'concentrated', requireDigest);
    assert.equal(missingDigest.exit, 2);
    assert.deepEqual(missingDigest.result.failures, ['FINAL_REPORT_INTEGRITY']);
    const withDigest = await check(correct, { reportSha256: expectedDigest }, 'concentrated', requireDigest);
    assert.equal(withDigest.exit, 0);
    assert.equal(withDigest.result.reportSha256, expectedDigest);
    const distributed = structuredClone(correct);
    distributed.scenario = 'distributed';
    distributed.vehicleAccess.fleetTenants = 12;
    Object.assign(distributed.endurance.planWorkload, { matchedCompanies: 12, superseded: 1_428 });
    distributed.endurance.planWorkload.leaseTakeover.seriesRows = 1;
    distributed.endurance.operatorCdrWorkload.accounts = 12;
    const distributedResult = await check(distributed, {}, 'distributed');
    assert.equal(distributedResult.exit, 0);
    assert.equal(distributedResult.result.reportedFleetTenants, 12);
    const billingFailures = [];
    for (const [label, change] of [
      ['billing ingress can read inbox', billing => { billing.ingress.can_read = true; }],
      ['billing ingress can change subscriptions', billing => { billing.ingress.can_change_subscription = true; }],
      ['billing provider readback missing', billing => { billing.providerRetrievals = 0; }],
      ['billing latency measurement missing', billing => { billing.p95Ms = null; }],
    ]) {
      const sample = structuredClone(correct);
      change(sample.endurance.billingWorkload);
      const { exit, result } = await check(sample);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      billingFailures.push({ exit, failures: result.failures });
    }
    assert.deepEqual(billingFailures, Array.from({ length: 4 }, () => ({ exit: 2, failures: ['BILLING_JOBS'] })));
    const reportFailures = [];
    for (const [label, change] of [
      ['report exports missing page', { detailPages: 2879 }],
      ['report exports understated rows', { reconciledRows: 156959 }],
      ['report exports wrong Wh and öre', { reconciledEnergyWh: 524_980_799, reconciledCostExcludingVatMinor: 27_082_081 }],
      ['report exports omit latency evidence', { p95Ms: null }],
    ]) {
      const sample = structuredClone(correct);
      Object.assign(sample.endurance.reportWorkload, change);
      const { exit, result } = await check(sample);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      reportFailures.push({ exit, failures: result.failures });
    }
    assert.deepEqual(reportFailures, Array.from({ length: 4 }, () => ({ exit: 2, failures: ['REPORTS'] })));
    const cdrFailures = [];
    for (const [label, report, scenario, change] of [
      ['operator CDR short by one Wh', correct, 'concentrated', { currentWh: 8_308_079 }],
      ['operator CDR wrong historical cost', correct, 'concentrated', { historyCostExcludingVatMinor: 463_681 }],
      ['operator CDR missing company', distributed, 'distributed', { accounts: 11 }],
      ['operator CDR missing conflict rejection', correct, 'concentrated', { rejected: 4_319 }],
    ]) {
      const sample = structuredClone(report);
      Object.assign(sample.endurance.operatorCdrWorkload, change);
      const { exit, result } = await check(sample, {}, scenario);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      cdrFailures.push({ exit, failures: result.failures });
    }
    assert.deepEqual(cdrFailures, Array.from({ length: 4 }, () => ({ exit: 2, failures: ['OPERATOR_CDR'] })));
    const storageFailures = [];
    for (const [label, change] of [
      ['missing free-space measurement', ({ storage }) => { delete storage.minimumObservedMiB; }],
      ['free space below hard reserve', ({ storage }) => { storage.minimumObservedMiB = 511; }],
      ['preflight says fit despite shortfall', ({ storagePlan }) => { storagePlan.availableMiB = 10_000; }],
      ['threshold does not include largest observed drop', ({ storage }) => { storage.stopThresholdMiB = 512; }],
    ]) {
      const report = structuredClone(correct);
      change(report.endurance);
      const { exit, result } = await check(report);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      storageFailures.push({ exit, failures: result.failures });
    }
    assert.deepEqual(storageFailures, Array.from({ length: 4 }, () => ({ exit: 2, failures: ['STORAGE_AND_READBACK'] })));
    const missingLeaseTakeover = structuredClone(correct);
    delete missingLeaseTakeover.endurance.planWorkload.leaseTakeover;
    const repeatedAfterLostAck = structuredClone(correct);
    repeatedAfterLostAck.endurance.planWorkload.lostAcknowledgement.attemptsAfterRestart = 2;
    const incompletePlanReadback = structuredClone(distributed);
    incompletePlanReadback.endurance.planWorkload.matchedCompanies = 11;
    incompletePlanReadback.endurance.planWorkload.reconciledEnergyWh -= 1;
    const planFailures = [];
    for (const [label, report, scenario, failure] of [
      ['missing lease takeover', missingLeaseTakeover, 'concentrated', 'PLAN_RECOVERY'],
      ['double execution after lost acknowledgement', repeatedAfterLostAck, 'concentrated', 'PLAN_RECOVERY'],
      ['one missing company and mismatched plan Wh', incompletePlanReadback, 'distributed', 'PLAN_COVERAGE'],
    ]) {
      const { exit, result } = await check(report, {}, scenario);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      planFailures.push({ exit, failures: result.failures });
    }
    assert.deepEqual(planFailures, [{ exit: 2, failures: ['PLAN_RECOVERY'] },
      { exit: 2, failures: ['PLAN_RECOVERY'] }, { exit: 2, failures: ['PLAN_COVERAGE'] }]);
    const wrongWh = structuredClone(correct);
    wrongWh.telemetry.reconciliation.storedEnergyWh -= 1;
    wrongWh.telemetry.reconciliation.expectedEnergyWh -= 1;
    const missingShadow = structuredClone(correct);
    missingShadow.telemetry.reconciliation.shadowRows -= 1;
    const wrongTelemetry = [];
    for (const [label, report] of [['matching but wrong Wh', wrongWh], ['one missing shadow', missingShadow]]) {
      const { exit, result } = await check(report);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      wrongTelemetry.push({ exit, failures: result.failures });
    }
    assert.deepEqual(wrongTelemetry, [{ exit: 2, failures: ['TELEMETRY_READBACK'] },
      { exit: 2, failures: ['TELEMETRY_READBACK'] }]);
    const accountedHttpDrop = structuredClone(correct);
    accountForOneHttpDrop(accountedHttpDrop);
    const accountedResult = await check(accountedHttpDrop);
    assert.equal(accountedResult.exit, 2);
    assert.deepEqual(accountedResult.result.failures, ['HTTP_SCHEDULE_LOSS']);
    assert.equal(accountedResult.result.droppedHttp, 1);

    const admittedHttpError = structuredClone(correct);
    const admittedSample = admittedHttpError.readSamples[0];
    for (const route of [admittedSample.routeSamples[0], admittedSample.routeSamplesByPhase.peak[0]]) {
      route.statuses['200'] -= 1;
      route.statuses['503'] = 1;
      route.errorCodes = { AUTH_UNAVAILABLE: 1 };
      route.expectedOutcomes -= 1;
      route.unexpectedOutcomes += 1;
    }
    const admittedHash = createHash('sha256').update(JSON.stringify(admittedHttpError) + '\n').digest('hex');
    const admittedResult = await check(admittedHttpError, { reportSha256: admittedHash }, 'concentrated', ['--require-report-sha256']);
    assert.equal(admittedResult.exit, 0);
    assert.equal(admittedResult.result.accepted, true);
    assert.equal(admittedResult.result.droppedHttp, 0);
    const fullDayAuthFailures = structuredClone(correct);
    replacePartnerResponses(fullDayAuthFailures, '401', 'UNAUTHENTICATED', 2);
    const fullDayAuthResult = await check(fullDayAuthFailures);
    assert.equal(fullDayAuthResult.exit, 0);
    assert.equal(fullDayAuthResult.result.accepted, true);
    const shiftedRoute = structuredClone(correct);
    const shiftedHttp = shiftedRoute.readSamples[0];
    for (const [first, deep] of [shiftedHttp.routeSamples, shiftedHttp.routeSamplesByPhase.peak]) {
      for (const [route, delta] of [[first, 1_000], [deep, -1_000]]) {
        route.attempts += delta;
        route.expectedOutcomes += delta;
        route.statuses['200'] += delta;
      }
    }
    const wrongDropRoute = structuredClone(accountedHttpDrop);
    const [first, deep] = wrongDropRoute.readSamples[0].routeSamples;
    for (const [route, delta] of [[first, -1], [deep, 1]]) {
      route.dropped += delta;
      route.unexpectedOutcomes += delta;
      route.expectedOutcomes -= delta;
      route.statuses['200'] -= delta;
    }
    const invalidRoutes = [
      ['1,000 deep page requests replaced', shiftedRoute, ['HTTP_ROUTE_SCHEDULE']],
      ['drop reported on a different route in the total', wrongDropRoute, ['HTTP_SCHEDULE_LOSS', 'HTTP_ROUTE_RECONCILIATION']],
    ];
    const routeResults = [];
    for (const [label, report] of invalidRoutes) {
      const { exit, result } = await check(report);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      routeResults.push({ exit, failures: result.failures });
    }
    assert.deepEqual(routeResults, invalidRoutes.map(([, , failures]) => ({ exit: 2, failures })));
    const conflictingHttpMinute = structuredClone(correct);
    const droppedHttpMinute = conflictingHttpMinute.readSamples[0].admissionByScheduledMinute.find(row => row.phase === 'peak');
    droppedHttpMinute.dropped = 37;
    droppedHttpMinute.admitted -= 37;
    droppedHttpMinute.finished -= 37;
    const repeatedHttpMinute = structuredClone(correct);
    repeatedHttpMinute.readSamples[0].admissionByScheduledMinute[0] = repeatedHttpMinute.readSamples[0].admissionByScheduledMinute[1];
    const missingHttpMinutes = structuredClone(correct);
    delete missingHttpMinutes.readSamples[0].admissionByScheduledMinute;
    const forgedHttpDropMap = structuredClone(accountedHttpDrop);
    forgedHttpDropMap.readSamples[0].droppedByScheduledMinute = {};
    for (const [label, report] of [
      ['37 drops concealed by totals', conflictingHttpMinute], ['duplicate HTTP minute', repeatedHttpMinute],
      ['missing HTTP minutes', missingHttpMinutes], ['missing drop in HTTP map', forgedHttpDropMap],
    ]) {
      const { exit, result } = await check(report);
      t.diagnostic(JSON.stringify({ label, exit, accepted: result.accepted, failures: result.failures }));
      assert.equal(exit, 2);
      assert.deepEqual(result.failures, ['HTTP_ADMISSION']);
    }
    const copied = await check(correct, {}, 'distributed');
    assert.equal(copied.exit, 2);
    assert.deepEqual(copied.result.failures, ['CANDIDATE_SCOPE', 'FLEET_TENANTS']);
    const relabeled = await check({ ...correct, scenario: 'distributed' }, {}, 'distributed');
    assert.equal(relabeled.exit, 2);
    assert.deepEqual(relabeled.result.failures, ['FLEET_TENANTS']);
    const wrongSource = structuredClone(correct);
    wrongSource.telemetry.samples[0].committedBySource.normal_observation += 1;
    wrongSource.telemetry.samples[0].committedBySource.reconnect_observation -= 1;
    const droppedObservations = structuredClone(correct);
    droppedObservations.telemetry.samples[0].dropped = 37;
    const failedWrites = structuredClone(correct);
    failedWrites.telemetry.samples[0].failures = { TELEMETRY_WRITE_ERROR: 1 };
    const missingFinished = structuredClone(correct);
    delete missingFinished.telemetry.samples[0].finished;
    const wrongPhaseAdmission = structuredClone(correct);
    wrongPhaseAdmission.telemetry.samples[0].admissionByPhase.peak.finished -= 1;
    const conflictingMinute = structuredClone(correct);
    const minute = conflictingMinute.telemetry.samples[0].admissionByScheduledMinute.find(row => row.phase === 'peak');
    minute.dropped = 37;
    minute.admitted -= 37;
    minute.finished -= 37;
    const repeatedMinute = structuredClone(correct);
    const repeatedWindows = repeatedMinute.telemetry.samples[0].admissionByScheduledMinute;
    repeatedWindows[0] = repeatedWindows[1];
    const duplicateSample = structuredClone(correct);
    duplicateSample.telemetry.samples.push(duplicateSample.telemetry.samples[0]);
    const wrongHistory = structuredClone(correct);
    wrongHistory.telemetry.reconciliation.history.observations -= 1;
    const missingWh = structuredClone(correct);
    delete missingWh.telemetry.reconciliation.expectedEnergyWh;
    delete missingWh.telemetry.reconciliation.storedEnergyWh;
    const missingRoute = structuredClone(correct);
    missingRoute.readSamples[0].routeSamplesByPhase.peak.pop();
    const missingPhase = structuredClone(correct);
    delete missingPhase.readSamples[0].routeSamplesByPhase.normal;
    const missingPlanCounts = structuredClone(correct);
    missingPlanCounts.endurance.planWorkload = { allIntervalsCompleted: true };
    const inconsistentBilling = structuredClone(correct);
    inconsistentBilling.endurance.billingWorkload.inbox.processed -= 1;
    const twoCompleted = { cadenceSeconds: 43_200, planned: 2, attempted: 2, completed: 2 };
    const twoPlans = structuredClone(correct);
    Object.assign(twoPlans.endurance.planWorkload, { cadenceSeconds: 43_200, plannedIntervals: 2, submitted: 2, completed: 2 });
    const twoReports = structuredClone(correct);
    Object.assign(twoReports.endurance.reportWorkload, twoCompleted, { accepted: 2 });
    const twoImports = structuredClone(correct);
    Object.assign(twoImports.endurance.operatorCdrWorkload, twoCompleted);
    const twoBillingJobs = structuredClone(correct);
    Object.assign(twoBillingJobs.endurance.billingWorkload, twoCompleted, { accepted: 4, processed: 4,
      failureStates: 2, paidStates: 2, replays: 2, inbox: { total: 4, processed: 4, invalid: 0 } });
    const wrongPlanCadence = structuredClone(correct);
    wrongPlanCadence.endurance.planWorkload.cadenceSeconds = 61;
    const missingFleetTenants = structuredClone(correct);
    delete missingFleetTenants.vehicleAccess;
    const missingFingerprint = structuredClone(correct);
    delete missingFingerprint.implementationSha256;
    for (const [report, status, failure] of [
      [wrongSource, {}, 'TELEMETRY_BY_SOURCE'], [wrongHistory, {}, 'TELEMETRY_HISTORY_TOTAL'],
      [droppedObservations, {}, 'TELEMETRY_ADMISSION'], [failedWrites, {}, 'TELEMETRY_ADMISSION'],
      [missingFinished, {}, 'TELEMETRY_ADMISSION'], [wrongPhaseAdmission, {}, 'TELEMETRY_ADMISSION'],
      [conflictingMinute, {}, 'TELEMETRY_ADMISSION'], [repeatedMinute, {}, 'TELEMETRY_ADMISSION'],
      [duplicateSample, {}, 'TELEMETRY_ADMISSION'],
      [missingWh, {}, 'TELEMETRY_READBACK'], [missingRoute, {}, 'HTTP_THRESHOLDS'],
      [missingPhase, {}, 'HTTP_THRESHOLDS'], [missingPlanCounts, {}, 'PLAN_JOBS'],
      [inconsistentBilling, {}, 'BILLING_JOBS'],
      [twoPlans, {}, 'PLAN_JOBS'], [twoReports, {}, 'REPORTS'], [twoImports, {}, 'OPERATOR_CDR'],
      [twoBillingJobs, {}, 'BILLING_JOBS'], [wrongPlanCadence, {}, 'PLAN_JOBS'],
      [{ ...correct, fixtureVehicles: 11_999 }, {}, 'CANDIDATE_SCOPE'],
      [{ ...correct, revision: 'd'.repeat(40) }, {}, 'CANDIDATE_SCOPE'],
      [missingFleetTenants, {}, 'FLEET_TENANTS'], [missingFingerprint, {}, 'IMPLEMENTATION_FINGERPRINT'],
      [{ ...correct, implementationSha256: 'c'.repeat(64) }, {}, 'IMPLEMENTATION_FINGERPRINT'],
      [correct, { reportBytes: 1 }, 'FINAL_REPORT_INTEGRITY'],
      [correct, { elapsedSeconds: 86_399 }, 'FINAL_REPORT_INTEGRITY'],
    ]) {
      const { exit, result } = await check(report, status);
      assert.equal(exit, 2);
      assert.equal(result.accepted, false);
      assert.deepEqual(result.failures, [failure]);
    }

    await t.test('short 780s profile validates its own terminal receipt and exact scheduled traffic', async () => {
      const short = structuredClone(correct);
      const segments = enduranceSegments(780, 60, 600);
      const reconnect = enduranceReconnect(segments, 60);
      const http = capacityLoadSchedule(segments, 'apiRequestsPerSecond');
      const telemetry = capacityTelemetrySchedule(segments, reconnect);
      const attempts = plannedMixedReadAttempts(http);
      const windowRows = ({ windows }) => windows.map(({ minute, phase, planned }) => ({ minute, phase, ...admission(planned) }));
      const completed = { planned: 13, attempted: 13, completed: 13 };
      short.connectionPools = { api: 6, telemetry: 4 };
      Object.assign(short.endurance, {
        segments: segments.map(segment => ({ ...segment, apiRequestsPerSecond: segment.phase === 'peak' ? 300 : 100,
          telemetryEventsPerSecond: segment.phase === 'peak' ? 600 : 230 })), reconnect,
        identity: { syntheticTokenLifetimeSeconds: 15 }, telemetryRelationBytes: 146_000_000,
        postgresStorageAtReadback: { databaseBytes: 178_000_000, walBytes: 352_000_000, cumulativeTempBytes: 0 },
      });
      delete short.endurance.storagePlan;
      Object.assign(short.endurance.planWorkload, { plannedIntervals: 13, submitted: 13, completed: 13,
        ...expectedEndurancePlanCoverage(13, 1) });
      Object.assign(short.endurance.reportWorkload, completed, { accepted: 13, ...expectedEnduranceReportExports(13) });
      Object.assign(short.endurance.operatorCdrWorkload, completed, expectedEnduranceOperatorCdr(13, 1));
      Object.assign(short.endurance.billingWorkload, completed, { accepted: 26, processed: 26, replays: 13,
        failureStates: 13, paidStates: 13, providerRetrievals: 91, inbox: { total: 26, processed: 26, invalid: 0 } });
      Object.assign(short.readSamples[0], { scheduledSeconds: 780, plannedRequests: 198_000, requests: 198_000,
        admitted: 198_000, finished: 198_000, admissionByScheduledMinute: windowRows(http),
        admissionByPhase: { normal: admission(18_000), peak: admission(180_000) }, routeSamples: routes(attempts.total),
        routeSamplesByPhase: { normal: routes(attempts.byPhase.normal), peak: routes(attempts.byPhase.peak) } });
      Object.assign(short.telemetry.samples[0], { scheduledSeconds: 780, ...admission(413_400), committed: 413_400,
        committedBySource: { normal_observation: 41_400, peak_observation: 360_000, reconnect_observation: 12_000 },
        admissionByScheduledMinute: windowRows(telemetry),
        admissionByPhase: { normal: admission(41_400), peak: admission(360_000), reconnect: admission(12_000) } });
      Object.assign(short.telemetry.reconciliation, { expectedEnergyWh: 15_422_442_000, storedEnergyWh: 15_422_442_000 });
      short.telemetry.reconciliation.history.observations = 413_403;

      function checkShort(report, flags = ['--short-780'], status = {}, scenario = 'concentrated') {
        const reportSha256 = createHash('sha256').update(JSON.stringify(report) + '\n').digest('hex');
        return check(report, { elapsedSeconds: 790, reportSha256, ...status }, scenario, flags);
      }
      const accepted = await checkShort(short);
      assert.equal(accepted.exit, 0);
      assert.equal(accepted.result.accepted, true);
      assert.equal(accepted.result.durationSeconds, 780);
      const shortAuthFailures = structuredClone(short);
      replacePartnerResponses(shortAuthFailures, '401', 'UNAUTHENTICATED', 2);
      const shortAuthResult = await checkShort(shortAuthFailures);
      assert.equal(shortAuthResult.exit, 2);
      assert.deepEqual(shortAuthResult.result.failures, ['HTTP_AUTH_REJECTIONS']);
      assert.equal(shortAuthResult.result.droppedHttp, 0);
      const shortUnavailable = structuredClone(short);
      replacePartnerResponses(shortUnavailable, '503', 'AUTH_UNAVAILABLE', 1);
      const unavailableResult = await checkShort(shortUnavailable);
      assert.equal(unavailableResult.exit, 0);
      assert.equal(unavailableResult.result.accepted, true);
      const distributedShort = structuredClone(short);
      distributedShort.scenario = 'distributed';
      distributedShort.vehicleAccess.fleetTenants = 12;
      Object.assign(distributedShort.endurance.planWorkload, expectedEndurancePlanCoverage(13, 12));
      distributedShort.endurance.planWorkload.leaseTakeover.seriesRows = 1;
      Object.assign(distributedShort.endurance.operatorCdrWorkload, expectedEnduranceOperatorCdr(13, 12));
      const acceptedDistributed = await checkShort(distributedShort, ['--short-780'], {}, 'distributed');
      assert.equal(acceptedDistributed.exit, 0);
      assert.equal(acceptedDistributed.result.reportedFleetTenants, 12);
      const wrongMode = await checkShort(short, []);
      assert.equal(wrongMode.exit, 2);
      assert.ok(wrongMode.result.failures.includes('SCHEDULE'));
      const missingHash = await checkShort(short, ['--short-780'], { reportSha256: undefined });
      assert.equal(missingHash.exit, 2);
      assert.deepEqual(missingHash.result.failures, ['FINAL_REPORT_INTEGRITY']);
      for (const [failure, mutate] of [
        ['HTTP_SCHEDULE_LOSS', accountForOneHttpDrop],
        ['HTTP_ADMISSION', report => report.readSamples[0].admissionByScheduledMinute.pop()],
        ['HTTP_ADMISSION', report => { delete report.readSamples[0].admissionByPhase.peak; }],
        ['TELEMETRY_READBACK', report => { report.telemetry.reconciliation.storedEnergyWh -= 1; }],
        ['TELEMETRY_HISTORY_TOTAL', report => { report.telemetry.reconciliation.history.observations -= 1; }],
        ['SHORT_PROFILE', report => { report.endurance.reconnect.startSeconds -= 1; }],
        ['STORAGE_AND_READBACK', report => { delete report.endurance.postgresStorageAtReadback; }],
        ['BILLING_JOBS', report => { report.endurance.billingWorkload.completed -= 1; }],
      ]) {
        const report = structuredClone(short);
        mutate(report);
        const outcome = await checkShort(report);
        assert.equal(outcome.exit, 2);
        assert.equal(outcome.result.accepted, false);
        assert.ok(outcome.result.failures.includes(failure), JSON.stringify(outcome.result));
      }
    });
    for (const args of [[], ['quick', implementationSha256], ['concentrated', 'unverified']]) {
      const child = spawnSync(process.execPath, [program, directory, revision, ...args], { encoding: 'utf8' });
      assert.equal(child.status, 1);
      assert.match(child.stderr, /Usage:/);
    }
    const invalidArtifact = () => spawnSync(process.execPath,
      [program, directory, revision, 'concentrated', implementationSha256, ...requireDigest], { encoding: 'utf8' });
    for (const status of ['{"status":', 'null']) {
      await writeFile(join(directory, 'final.json'), status);
      const badStatus = invalidArtifact();
      assert.equal(badStatus.status, 2);
      assert.equal(badStatus.stderr, '');
      assert.deepEqual(JSON.parse(badStatus.stdout), { complete: false, accepted: false, reason: 'FINAL_STATUS_INVALID' });
    }
    await writeFile(join(directory, 'final.json'), JSON.stringify({ status: 'finished' }));
    for (const report of ['{"phase":"endurance', 'null', Buffer.from([0xff])]) {
      await writeFile(join(directory, 'native.jsonl'), report);
      const badReport = invalidArtifact();
      assert.equal(badReport.status, 2);
      assert.equal(badReport.stderr, '');
      assert.deepEqual(JSON.parse(badReport.stdout), { complete: true, accepted: false, reason: 'NATIVE_REPORT_INVALID' });
    }
    await rm(join(directory, 'native.jsonl'));
    const missingReport = invalidArtifact();
    assert.equal(missingReport.status, 2);
    assert.equal(missingReport.stderr, '');
    assert.deepEqual(JSON.parse(missingReport.stdout), { complete: true, accepted: false, reason: 'NATIVE_REPORT_UNAVAILABLE' });
    await rm(join(directory, 'final.json'));
    const pending = spawnSync(process.execPath, [program, directory, revision, 'concentrated', implementationSha256], { encoding: 'utf8' });
    assert.equal(pending.status, 3);
    assert.deepEqual(JSON.parse(pending.stdout), { complete: false, accepted: false, reason: 'FINAL_STATUS_UNAVAILABLE' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('billing workload refuses external and non-fixture PostgreSQL before creating any role', async () => {
  const urls = [
    'postgres://user@db.example:5432/capacity_concentrated',
    'postgres://user@127.0.0.1:5432/charging_subscription',
    'postgres://user@127.0.0.1:5432/capacity_distributed?host=db.example',
  ];
  for (const connectionString of urls) {
    await assert.rejects(prepareEnduranceBilling({
      pool: { options: { connectionString }, query: () => assert.fail('unexpected database query') },
    }), { name: 'AssertionError' });
  }
});

test('successful operator CDR receipts do not pass without matching durable revisions', async () => {
  let calls = 0;
  const errors = ['CHARGING_EVIDENCE_ACCOUNT_CONFLICT', 'CHARGING_EVIDENCE_PAYLOAD_CONFLICT',
    'CHARGING_EVIDENCE_REVISION_CONFLICT'];
  const result = await measureEnduranceOperatorCdr({
    signal: new AbortController().signal, started: performance.now(), durationSeconds: 1, intervalSeconds: 1,
    accountIds: ['billing-account'], foreignAccountId: 'foreign-account',
    importChargingEvidence: async () => {
      calls += 1;
      if (calls > 3) throw Error(errors[calls - 4]);
      return { evidenceId: 'fixture', revision: calls === 2 ? 2 : 1, currentRevision: calls === 1 ? 1 : 2,
        replayed: calls === 3 };
    },
    db: { transaction: async role => { assert.equal(role, 'worker'); return { rows: [] }; } },
  });
  assert.equal(calls, 6);
  assert.equal(result.completed, 1);
  assert.equal(result.rejected, 3);
  assert.equal(result.reconciled, false);
  assert.equal(result.allImportsCompleted, false);
});

test('a report with valid totals and altered frozen row provenance fails the endurance gate', async () => {
  const period = { month: '2026-10', currency: 'SEK', documentCount: '1', publicEnergyWh: '1500',
    publicCostExcludingVatMinor: '-14' };
  const row = { evidenceId: 'fixture-evidence', revision: 1, startsAt: '1792836000000', endsAt: '1792839600000',
    energyWh: '1500', publicCostExcludingVatMinor: '-14' };
  const billing = { tenant: { id: 'fixture-account', roamingCost: { period, exportRows: [row] } } };
  const result = await measureEnduranceReports({
    actors: { billing }, signal: new AbortController().signal, started: performance.now(),
    durationSeconds: 1, intervalSeconds: 1,
    request: async () => ({ status: 200, body: { items: [{ ...period, closedAt: '2026-11-01T10:00:00Z' }] } }),
    makeRoamingCsvPart: async ({ api }) => {
      await api.request('detail-page-1');
      await api.request('detail-page-2');
      return { fileName: 'flexexa-roaming-2026-10.csv', next: null, count: 1n,
        text: 'period,valuta,bevis_id,revision,start_utc,slut_utc,energi_wh,kostnad_exkl_moms_ore\r\n'
          + '2026-10,SEK,fixture-evidence,2,2026-10-24T10:00:00.000Z,2026-10-24T11:00:00.000Z,1500,-14\r\n' };
    },
  });
  assert.equal(result.attempted, 1);
  assert.equal(result.accepted, 1);
  assert.equal(result.completed, 0);
  assert.equal(result.detailPages, 2);
  assert.equal(result.failedStage, 'export');
  assert.equal(result.allReportsCompleted, false);
});

test('endurance credentials renew while preserving authentication time, OAuth and the durable session', () => {
  let epochMs = 10_000;
  const rejections = [];
  const identity = capacityIdentity({
    issuer: 'https://capacity.test', lifetimeSeconds: 5, renew: true, clock: () => epochMs,
    onRejected: reason => rejections.push(reason),
  });
  const credential = identity.credential('subject', { oauthClientId: 'registered-client' });
  const first = credential();
  epochMs = 14_000;
  const second = credential();
  assert.notEqual(first, second);
  assert.equal(identity.user(first).id, 'subject');
  assert.equal(unpack(second).session_id, unpack(first).session_id);
  assert.equal(unpack(second).client_id, unpack(first).client_id);
  assert.deepEqual(unpack(second).amr, unpack(first).amr);
  assert.equal(unpack(second).iat, 14);
  epochMs = 15_000;
  assert.equal(identity.user(first), null);
  assert.equal(identity.user('unknown'), null);
  for (let iteration = 0; iteration < 1_000; iteration += 1) {
    epochMs += 4_000;
    assert.equal(identity.user(credential()).id, 'subject');
  }
  assert.deepEqual(identity.stats(), { sessions: 1, renewals: 1_001, registeredTestTokens: 2 });
  assert.deepEqual(rejections, ['EXPIRED_FIXTURE_TOKEN', 'UNKNOWN_FIXTURE_TOKEN']);
});

test('bounded and exact latency recorders retain counts and report their known percentile range', () => {
  const exact = capacityTimings(), bounded = capacityTimings(true);
  assert.equal(exact.percentile(0.95), null);
  assert.equal(bounded.percentile(0.95), null);
  for (let latency = 1; latency <= 1_000; latency += 1) {
    exact.add(latency);
    bounded.add(latency);
  }
  assert.equal(exact.percentile(0.95), 950);
  assert.ok(Math.abs(bounded.percentile(0.95) - 950) <= 1);
  assert.ok(Math.abs(bounded.percentile(0.99) - 990) <= 1);
  assert.equal(bounded.count, 1_000);
  bounded.add(86_400_001);
  assert.equal(bounded.count, 1_001);
  assert.equal(bounded.clipped, 1);
});

test('unavailable scratch storage stops the schedule before issuing a request', async () => {
  const disk = await enduranceStorageGuard(join(tmpdir(), randomUUID(), 'absent'));
  try {
    assert.equal(disk.signal.reason, 'SCRATCH_SPACE_UNAVAILABLE');
    const sampled = await measureMixedReads(() => assert.fail('disk stop must prevent requests'), {}, 100, 600,
      { bounded: true, signal: disk.signal });
    assert.equal(sampled.plannedRequests, 60_000);
    assert.equal(sampled.requests, 0);
    assert.equal(sampled.admitted, 0);
    assert.equal(sampled.finished, 0);
    assert.deepEqual(sampled.admissionByScheduledMinute, []);
    assert.deepEqual(sampled.routeSamples, []);
  } finally {
    assert.equal(disk.stop().stopReason, 'SCRATCH_SPACE_UNAVAILABLE');
  }
});


test('24-hour preflight rejects the previously insufficient volume and short samples retain the long-run floor', () => {
  const sample = { scope: 'local_loopback_native_postgres', phase: 'endurance', revision: 'short-fixture',
    endurance: { scheduleCompleted: true, telemetryRelationBytes: 46_751_744,
      storage: { minimumObservedMiB: 7_000 } },
    telemetry: { samples: [{ committed: 138_000, dropped: 0, scheduled: 138_000, allObservationsCommitted: true }],
      reconciliation: { incorrectRows: 0, history: { available: true, observations: 138_003 } } } };
  const budget = { walMiB: 512, temporaryMiB: 128, otherRelationsMiB: 256, parallelBuildMiB: 0, sampleStartingFreeMiB: 7_200 };
  const mib = 1_048_576;
  const forecast = projectEnduranceStorage(sample, 8_257 * mib, budget);
  assert.equal(forecast.projectedRows, 20_106_003);
  assert.equal(forecast.projectedRelationMiB, 7_805);
  assert.equal(forecast.nonTelemetryMiB, 1_245);
  assert.equal(forecast.minimumRequiredMiB, 9_562);
  assert.equal(forecast.shortfallMiB, 1_305);
  assert.equal(forecast.fitsStorageBudget, false);
  assert.equal(projectEnduranceStorage(sample, 9_471 * mib, budget).fitsStorageBudget, false);
  assert.equal(projectEnduranceStorage(sample, 9_557 * mib, budget).fitsStorageBudget, false);
  assert.equal(projectEnduranceStorage(sample, 9_562 * mib, budget).fitsStorageBudget, true);
  const withBuild = projectEnduranceStorage(sample, 9_562 * mib, { ...budget, parallelBuildMiB: 512 });
  assert.equal(withBuild.nonTelemetryMiB, 1_757);
  assert.equal(withBuild.fitsStorageBudget, false);
  assert.throws(() => projectEnduranceStorage({ ...sample, phase: 'peak' }, 10_000 * mib, budget), /native endurance report/);
});

test('storage-stopped evidence calibrates storage and preserves all recorded losses', () => {
  const sample = { scope: 'local_loopback_native_postgres', phase: 'endurance', revision: 'aborted-fixture',
    endurance: { scheduleCompleted: false, telemetryRelationBytes: 6_952_026_112,
      storage: { minimumObservedMiB: 511, stopReason: 'SCRATCH_SPACE_LOW' } },
    telemetry: { samples: [{ committed: 17_081_015, dropped: 73, scheduled: 17_081_088, allObservationsCommitted: false }],
      reconciliation: { incorrectRows: 0, history: { available: true, observations: 17_081_018 } } } };
  const budget = { walMiB: 512, temporaryMiB: 128, otherRelationsMiB: 256, parallelBuildMiB: 256, sampleStartingFreeMiB: 8_257 };
  const forecast = projectEnduranceStorage(sample, 8_257 * 1_048_576, budget);
  assert.equal(forecast.sampleStoppedForStorage, true);
  assert.equal(forecast.minimumRequiredMiB, 9_818);
  assert.equal(sample.telemetry.samples[0].dropped, 73);
  sample.telemetry.samples[0].dropped = 72;
  assert.throws(() => projectEnduranceStorage(sample, 8_257 * 1_048_576, budget), /account for scheduled observations/);
});

test('storage guard preserves the reserve plus the largest decline seen between checks', async () => {
  const samples = [600, 540];
  const disk = await enduranceStorageGuard('fake-scratch', {
    intervalMs: 1, filesystem: async () => ({ bsize: 1_048_576, bavail: samples.shift() }),
  });
  try {
    await delay(30);
    assert.equal(disk.signal.reason, 'SCRATCH_SPACE_LOW');
    assert.deepEqual(disk.stop(), { minimumFreeMiB: 512, minimumObservedMiB: 540,
      largestDropMiB: 60, stopThresholdMiB: 572, stopReason: 'SCRATCH_SPACE_LOW' });
  } finally { disk.stop(); }
});

test('finishing waits for a pending guard probe and checks again after readback', async () => {
  const periodic = Promise.withResolvers();
  const started = Promise.withResolvers();
  const mib = 1_048_576;
  let probes = 0;
  const deadline = setTimeout(() => started.reject(Error('No periodic probe')), 1_000);
  const disk = await enduranceStorageGuard('fake-scratch', {
    intervalMs: 1,
    filesystem: async () => {
      probes += 1;
      if (probes === 1) return { bsize: mib, bavail: 6_500 };
      if (probes === 2) {
        started.resolve();
        return periodic.promise;
      }
      return { bsize: mib, bavail: 900 };
    },
  });
  try {
    await started.promise;
    const finished = disk.finish();
    assert.equal(disk.signal.aborted, false);
    assert.equal(probes, 2);
    periodic.resolve({ bsize: mib, bavail: 6_400 });
    assert.deepEqual(await finished, { minimumFreeMiB: 512, minimumObservedMiB: 900,
      largestDropMiB: 5_500, stopThresholdMiB: 6_012, stopReason: 'SCRATCH_SPACE_LOW' });
    assert.equal(disk.signal.reason, 'SCRATCH_SPACE_LOW');
    assert.equal(probes, 3);
  } finally {
    clearTimeout(deadline);
    disk.stop();
  }
});

test('cooperative stop remains active through readback and is removed after cleanup', {
  skip: process.platform === 'win32',
}, async () => {
  const before = process.listenerCount('SIGUSR2');
  let probes = 0;
  const guard = await enduranceStorageGuard('scratch', {
    observeAfterAbort: true, filesystem: async () => {
      probes += 1;
      return { bsize: 1_048_576, bavail: 2_000 };
    },
  });
  try {
    assert.equal(process.listenerCount('SIGUSR2'), before + 1);
    process.emit('SIGUSR2');
    assert.equal(guard.signal.reason, 'INTERRUPTED');
    process.emit('SIGUSR2');
    assert.equal(process.listenerCount('SIGUSR2'), before + 1);
    assert.equal((await guard.finish()).stopReason, 'INTERRUPTED');
    assert.equal(probes, 2);
    assert.equal(process.listenerCount('SIGUSR2'), before);
  } finally {
    guard.stop();
  }
});

test('readback can update minimum storage after an endurance schedule stop', async () => {
  const mib = 1_048_576;
  const samples = [510, 495];
  const disk = await enduranceStorageGuard('fake-scratch', {
    observeAfterAbort: true, filesystem: async () => ({ bsize: mib, bavail: samples.shift() }),
  });
  try {
    assert.equal(disk.signal.reason, 'SCRATCH_SPACE_LOW');
    assert.deepEqual(await disk.finish(), { minimumFreeMiB: 512, minimumObservedMiB: 495,
      largestDropMiB: 15, stopThresholdMiB: 527, stopReason: 'SCRATCH_SPACE_LOW' });
  } finally {
    disk.stop();
  }
});

test('a read threshold or required denial failure rejects a completed capacity sample', () => {
  const passed = { withinProposedThresholds: true };
  const exceeded = { withinProposedThresholds: false };
  const denied = { accessChecksPassed: true };
  const unexpectedDenial = { accessChecksPassed: false };
  assert.equal(httpSamplesMeetThresholds([passed, { routeSamples: [passed, denied] }]), true);
  assert.equal(httpSamplesMeetThresholds([exceeded]), false);
  assert.equal(httpSamplesMeetThresholds([{ routeSamples: [exceeded, denied] }]), false);
  assert.equal(httpSamplesMeetThresholds([{ routeSamples: [passed, unexpectedDenial] }]), false);
  assert.equal(httpSamplesMeetThresholds([{ routeSamples: [passed],
    routeSamplesByPhase: { normal: [passed], peak: [exceeded] } }]), false);
});


test('load admission yields once in an overdue full queue and accounts for any remaining drop', async () => {
  const admission = capacityAdmission(1);
  let pending = 1;
  const completion = yieldLoop().then(() => { pending -= 1; });
  assert.equal(admission.shouldYield(pending, false), true);
  assert.equal(admission.shouldYield(pending, false), false);
  await yieldLoop();
  await completion;
  const admitted = admission.record(59_999, 800, pending, true);
  admitted.finished += 1;
  assert.equal(admission.shouldYield(0, false), false);
  assert.equal(admission.shouldYield(1, true), false);
  assert.equal(admission.shouldYield(1, false), true);
  assert.equal(admission.shouldYield(1, false), false);
  admission.record(60_000, 850, 1, true);
  admission.record(60_003.333, 852.334, 1, false);
  admission.record(60_006.666, 851.003, 1, false);
  assert.deepEqual(admission.summary(), { admitted: 1, finished: 1, droppedByScheduledMinute: { '2': 3 },
    admissionByScheduledMinute: [
      { minute: 1, scheduled: 1, admitted: 1, finished: 1, dropped: 0, capacityYields: 1, admittedAfterYield: 1,
        maxAdmissionLagMs: 800 },
      { minute: 2, scheduled: 3, admitted: 0, finished: 0, dropped: 3, capacityYields: 1, admittedAfterYield: 0,
        maxAdmissionLagMs: 852.3, dropOffsetsMs: {
          first: { scheduled: 60_000, observed: 60_850 },
          last: { scheduled: 60_006.7, observed: 60_857.7 },
        } },
    ] });
});

test('the contractual peak replaces normal traffic on one fixed endurance clock', () => {
  const full = enduranceSegments(86_400);
  assert.deepEqual(full, [
    { phase: 'normal', startSeconds: 0, durationSeconds: 43_200 },
    { phase: 'peak', startSeconds: 43_200, durationSeconds: 600 },
    { phase: 'normal', startSeconds: 43_800, durationSeconds: 42_600 },
  ]);
  assert.equal(capacityLoadSchedule(full, 'apiRequestsPerSecond').planned, 8_760_000);
  assert.equal(capacityLoadSchedule(full, 'telemetryEventsPerSecond').planned, 20_094_000);
  assert.throws(() => enduranceSegments(86_400, 1, 600), /profile peak/);
  assert.throws(() => enduranceSegments(5, 4, 2), /within the phase/);

  const short = capacityLoadSchedule(enduranceSegments(63, 59, 2), 'apiRequestsPerSecond');
  assert.deepEqual(short.windows, [
    { minute: 1, phase: 'normal', planned: 5_900 },
    { minute: 1, phase: 'peak', planned: 300 },
    { minute: 2, phase: 'peak', planned: 300 },
    { minute: 2, phase: 'normal', planned: 200 },
  ]);
  assert.deepEqual(capacityLoadSchedule(enduranceSegments(5, 1, 2), 'telemetryEventsPerSecond').windows, [
    { minute: 1, phase: 'normal', planned: 690 },
    { minute: 1, phase: 'peak', planned: 1_200 },
  ]);
  const offsets = [...short.events()];
  assert.equal(offsets.length, 6_700);
  assert.equal(offsets[5_899].offsetMs, 58_990);
  assert.deepEqual(offsets[5_900], { phase: 'peak', offsetMs: 59_000 });
  assert.deepEqual(offsets[6_500], { phase: 'normal', offsetMs: 61_000 });
  assert.equal(offsets.at(-1).offsetMs, 62_990);
});

test('endurance reconnect adds all vehicles to the normal telemetry rate on the same clock', () => {
  const full = enduranceSegments(86_400);
  const fullReconnect = enduranceReconnect(full);
  assert.deepEqual(fullReconnect, { startSeconds: 43_800, durationSeconds: 60, additionalEvents: 12_000 });
  const fullSchedule = capacityTelemetrySchedule(full, fullReconnect);
  assert.equal(fullSchedule.planned, 20_106_000);
  assert.deepEqual(fullSchedule.windows.filter(window => window.minute === 731), [
    { minute: 731, phase: 'normal', planned: 13_800 },
    { minute: 731, phase: 'reconnect', planned: 12_000 },
  ]);
  assert.throws(() => enduranceReconnect(full, 1), /contractual reconnect/);
  assert.throws(() => enduranceReconnect(enduranceSegments(5, 3, 1), 2), /must fit/);

  const short = enduranceSegments(63, 58, 1);
  const schedule = capacityTelemetrySchedule(short, enduranceReconnect(short, 2));
  const events = [...schedule.events()];
  assert.equal(events.length, 63 * 230 + 370 + 400);
  assert.ok(events.every((event, index) => index === 0 || event.offsetMs >= events[index - 1].offsetMs));
  const bursts = events.filter(event => event.phase === 'reconnect');
  assert.equal(bursts.length, 400);
  assert.equal(bursts[0].offsetMs, 59_000);
  assert.equal(bursts.at(-1).offsetMs, 60_995);
  const admission = capacityAdmission(1, schedule.windows);
  for (const event of events) admission.record(event.offsetMs, 0, 1, false, event.phase);
  assert.deepEqual(admission.summary().admissionByPhase.reconnect,
    { planned: 400, scheduled: 400, admitted: 0, finished: 0, dropped: 400, unreached: 0 });
});

test('mixed admission keeps absolute minutes, phase drops, and unreached work after the deadline', () => {
  const schedule = capacityLoadSchedule(enduranceSegments(5, 1, 2), 'apiRequestsPerSecond');
  const admission = capacityAdmission(1, schedule.windows);
  const original = admission.record(10, 0, 0, false, 'normal');
  admission.record(1_000, 0, 1, false, 'peak');
  original.finished += 1;
  admission.record(3_000, 0, 1, false, 'normal');
  const result = admission.summary();
  assert.deepEqual(result.droppedByScheduledMinute, { 1: 2 });
  assert.deepEqual(result.admissionByPhase, {
    normal: { planned: 300, scheduled: 2, admitted: 1, finished: 1, dropped: 1, unreached: 298 },
    peak: { planned: 600, scheduled: 1, admitted: 0, finished: 0, dropped: 1, unreached: 599 },
  });
  assert.deepEqual(result.admissionByScheduledMinute.map(({ minute, phase }) => [minute, phase]),
    [[1, 'normal'], [1, 'peak']]);
});

test('worker rehearsals refuse a nonlocal or nonfixture database before creating roles', async () => {
  for (const connectionString of ['postgres://user@db.example:5432/capacity_concentrated',
    'postgres://user@127.0.0.1:5432/charging',
    'postgres://user@127.0.0.1:5432/capacity_concentrated?host=db.example']) {
    await assert.rejects(prepareCapacityPlanWorkerRehearsals({
      pool: { options: { connectionString }, query: () => assert.fail('unapproved database accessed') },
    }), { name: 'AssertionError' });
  }
});

for (const [option, expectedStage, evidence] of [
  ['rehearseLostAck', 'worker_lost_ack', 'lostAcknowledgement'],
  ['rehearseLeaseTakeover', 'worker_lease_takeover', 'leaseTakeover'],
]) {
  test(`an unverified ${expectedStage} rehearsal fails the endurance plan result without fallback`, async () => {
    const signal = new AbortController().signal;
    const actor = { tenant: { id: 'tenant' } };
    const result = await measureEndurancePlans({
      request: async (_actor, path) => path === 'energy-plans'
        ? { status: 202, body: { id: 'fixture-job' } }
        : { status: 200, body: { status: 'queued', result: null } },
      fixtures: { owners: new Map([['tenant', actor]]), testVehicleIds: new Map([['car', 'resource']]) },
      vehicles: [{ tenantId: 'tenant', vehicleId: 'car', siteId: 'site' }],
      runFleetPlanJob: () => assert.fail('the rehearsal must not silently fall back'),
      [option]: async (id, stop) => {
        assert.equal(id, 'fixture-job');
        assert.equal(stop, signal);
        throw Error('No worker restart evidence');
      },
      durationSeconds: 1, intervalSeconds: 1, signal,
    });
    assert.equal(result.submitted, 1);
    assert.equal(result.completed, 0);
    assert.equal(result.failedStage, expectedStage);
    assert.equal(result.allIntervalsCompleted, false);
    assert.equal(result[evidence], null);
  });
}
