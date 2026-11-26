import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldLoop, setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { enduranceStorageGuard, projectEnduranceStorage } from './capacity-endurance.mjs';
import { capacityIdentity } from './capacity-identity.mjs';
import { httpSamplesMeetThresholds, measureMixedReads } from './capacity-mixed-routes.mjs';
import { capacityTimings } from './capacity-timings.mjs';
import { capacityAdmission } from './capacity-admission.mjs';

const unpack = token => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));

test('endurance credentials renew while preserving authentication time, OAuth and the durable session', () => {
  let epochMs = 10_000;
  const identity = capacityIdentity({ issuer: 'https://capacity.test', lifetimeSeconds: 5, renew: true, clock: () => epochMs });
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
  for (let iteration = 0; iteration < 1_000; iteration += 1) {
    epochMs += 4_000;
    assert.equal(identity.user(credential()).id, 'subject');
  }
  assert.deepEqual(identity.stats(), { sessions: 1, renewals: 1_001, registeredTestTokens: 2 });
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
  assert.equal(forecast.projectedRows, 19_872_003);
  assert.equal(forecast.projectedRelationMiB, 7_714);
  assert.equal(forecast.nonTelemetryMiB, 1_245);
  assert.equal(forecast.minimumRequiredMiB, 9_471);
  assert.equal(forecast.shortfallMiB, 1_214);
  assert.equal(forecast.fitsStorageBudget, false);
  assert.equal(projectEnduranceStorage(sample, 9_471 * mib, budget).fitsStorageBudget, true);
  const withBuild = projectEnduranceStorage(sample, 9_471 * mib, { ...budget, parallelBuildMiB: 512 });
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
  assert.equal(forecast.minimumRequiredMiB, 9_727);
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
  assert.deepEqual(admission.summary(), { admitted: 1, finished: 1, droppedByScheduledMinute: { '2': 1 },
    admissionByScheduledMinute: [
      { minute: 1, scheduled: 1, admitted: 1, finished: 1, dropped: 0, capacityYields: 1, admittedAfterYield: 1,
        maxAdmissionLagMs: 800 },
      { minute: 2, scheduled: 1, admitted: 0, finished: 0, dropped: 1, capacityYields: 1, admittedAfterYield: 0,
        maxAdmissionLagMs: 850 },
    ] });
});
