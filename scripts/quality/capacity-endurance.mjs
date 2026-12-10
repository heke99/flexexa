import assert from 'node:assert/strict';
import { readFile, statfs } from 'node:fs/promises';
import { profile } from './capacity-profile.mjs';
import { capacityTelemetrySchedule, enduranceReconnect, enduranceSegments } from './capacity-load-schedule.mjs';

const mebibyte = 1_048_576;
const minimumFreeMiB = 512;
const budgetFields = ['walMiB', 'temporaryMiB', 'otherRelationsMiB', 'parallelBuildMiB'];
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;

export function projectEnduranceStorage(sample, availableBytes, budget) {
  const telemetry = sample.telemetry?.samples?.[0];
  const reconciliation = sample.telemetry?.reconciliation;
  const history = reconciliation?.history;
  const relationBytes = sample.endurance?.telemetryRelationBytes;
  const successful = sample.endurance?.scheduleCompleted && telemetry?.allObservationsCommitted;
  const stoppedForStorage = sample.endurance?.storage?.stopReason === 'SCRATCH_SPACE_LOW';
  assert.ok(sample.scope === 'local_loopback_native_postgres' && sample.phase === 'endurance'
    && (successful || stoppedForStorage) && history?.available && reconciliation.incorrectRows === 0,
  'Supply a completed or storage-stopped native endurance report with reconciled telemetry');
  const failed = Object.values(telemetry?.failures ?? {}).reduce((count, value) => count + value, 0);
  assert.ok(nonnegativeInteger(history.observations) && nonnegativeInteger(telemetry?.committed)
    && telemetry.committed > 0 && history.observations >= telemetry.committed
    && telemetry.committed + telemetry.dropped + failed === telemetry.scheduled
    && nonnegativeInteger(relationBytes) && relationBytes > 0,
  'Endurance report must account for scheduled observations and measured telemetry table/index bytes');
  assert.ok(nonnegativeInteger(availableBytes), 'Invalid available filesystem size');
  assert.ok(budget && budgetFields.every(key => nonnegativeInteger(budget[key]))
    && budget.walMiB > 0 && budget.temporaryMiB > 0 && budget.otherRelationsMiB > 0,
  'Supply positive WAL, temporary-file and other-relation allowances plus an explicit parallel-build allowance');
  const allowances = Object.fromEntries(budgetFields.map(key => [key, budget[key]]));
  const { enduranceSeconds, enduranceStorageCalibration: calibration } = profile.load;
  const segments = enduranceSegments(enduranceSeconds);
  const scheduled = capacityTelemetrySchedule(segments, enduranceReconnect(segments));
  const projectedRows = scheduled.planned + history.observations - telemetry.committed;
  const bytesPerRow = Math.max(relationBytes / history.observations, calibration.telemetryRelationBytes / calibration.observations);
  const projectedRelationMiB = Math.ceil(bytesPerRow * projectedRows / mebibyte);
  const availableMiB = Math.floor(availableBytes / mebibyte);
  const sampleStartingFreeMiB = sample.endurance.startingFreeMiB ?? sample.endurance.storagePlan?.availableMiB
    ?? budget.sampleStartingFreeMiB;
  const sampleMinimumFreeMiB = sample.endurance.storage?.minimumObservedMiB;
  assert.ok(nonnegativeInteger(sampleStartingFreeMiB) && nonnegativeInteger(sampleMinimumFreeMiB),
    'Supply the sample starting free space from its preflight and use its observed minimum from the endurance report');
  const observedConsumedMiB = Math.max(0, sampleStartingFreeMiB - sampleMinimumFreeMiB);
  const observedOtherMiB = Math.max(0, observedConsumedMiB - Math.floor(relationBytes / mebibyte));
  const declaredOtherMiB = allowances.walMiB + allowances.otherRelationsMiB;
  const calibratedOtherMiB = calibration.startingFreeMiB - calibration.minimumFreeMiB
    - Math.floor(calibration.telemetryRelationBytes / mebibyte);
  const nonTelemetryMiB = Math.max(observedOtherMiB, calibratedOtherMiB, declaredOtherMiB)
    + allowances.temporaryMiB + allowances.parallelBuildMiB;
  const minimumRequiredMiB = projectedRelationMiB + nonTelemetryMiB + minimumFreeMiB;
  assert.ok(Number.isSafeInteger(minimumRequiredMiB), 'Storage allowances exceed supported range');
  return { sampleRevision: sample.revision, sampleRows: history.observations, sampleRelationBytes: relationBytes,
    sampleStoppedForStorage: stoppedForStorage, calibrationRevision: calibration.revision, observedConsumedMiB,
    observedOtherMiB, calibratedOtherMiB, allowances, nonTelemetryMiB,
    projectedRows, projectedRelationMiB, guardReserveMiB: minimumFreeMiB, minimumRequiredMiB, availableMiB,
    shortfallMiB: Math.max(0, minimumRequiredMiB - availableMiB),
    fitsStorageBudget: availableMiB >= minimumRequiredMiB };
}

export async function readEnduranceStoragePlan(samplePath, budgetPath, scratchDir) {
  const [sample, budget, disk] = await Promise.all([readFile(samplePath, 'utf8'), readFile(budgetPath, 'utf8'), statfs(scratchDir)]);
  return projectEnduranceStorage(JSON.parse(sample), disk.bsize * disk.bavail, JSON.parse(budget));
}

export function verifiesEnduranceStorageGuard(endurance) {
  const { storage, readbackError } = endurance ?? {};
  return !readbackError && storage?.stopReason === null && storage.minimumFreeMiB === minimumFreeMiB
    && nonnegativeInteger(storage.minimumObservedMiB) && storage.minimumObservedMiB > minimumFreeMiB
    && nonnegativeInteger(storage.largestDropMiB) && storage.stopThresholdMiB === minimumFreeMiB + storage.largestDropMiB;
}

export function verifiesEnduranceStorage(endurance, projectedRows) {
  const { storagePlan: plan, startingFreeMiB } = endurance ?? {};
  return plan?.fitsStorageBudget === true && verifiesEnduranceStorageGuard(endurance)
    && [startingFreeMiB, plan.availableMiB, plan.minimumRequiredMiB, plan.projectedRelationMiB, plan.nonTelemetryMiB]
      .every(nonnegativeInteger)
    && plan.projectedRows === projectedRows && plan.projectedRelationMiB > 0 && plan.nonTelemetryMiB > 0
    && plan.guardReserveMiB === minimumFreeMiB
    && plan.minimumRequiredMiB === plan.projectedRelationMiB + plan.nonTelemetryMiB + plan.guardReserveMiB
    && plan.availableMiB >= plan.minimumRequiredMiB && plan.shortfallMiB === 0;
}

export async function enduranceStorageGuard(path, {
  filesystem = statfs, intervalMs = 15_000, observeAfterAbort = false,
} = {}) {
  const controller = new AbortController();
  let previousFreeMiB = null;
  let minimumObservedMiB = Infinity;
  let largestDropMiB = 0;
  let probeInProgress;
  async function readFreeSpace() {
    try {
      const data = await filesystem(path);
      const freeMiB = Math.floor(data.bsize * data.bavail / mebibyte);
      minimumObservedMiB = Math.min(minimumObservedMiB, freeMiB);
      if (previousFreeMiB !== null) largestDropMiB = Math.max(largestDropMiB, previousFreeMiB - freeMiB);
      previousFreeMiB = freeMiB;
      // Leave room for one more measured fall between probes, in addition to the hard reserve.
      if (freeMiB <= minimumFreeMiB + largestDropMiB) controller.abort('SCRATCH_SPACE_LOW');
    } catch {
      controller.abort('SCRATCH_SPACE_UNAVAILABLE');
    }
  }
  function probe() {
    if (probeInProgress || (controller.signal.aborted && !observeAfterAbort)) return probeInProgress;
    probeInProgress = readFreeSpace().finally(() => { probeInProgress = undefined; });
    return probeInProgress;
  }
  await probe();
  const interval = setInterval(probe, intervalMs);
  interval.unref();
  const interrupt = () => controller.abort('INTERRUPTED');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  // Embedded PostgreSQL also handles SIGINT and SIGTERM. A supervisor must
  // use a separate signal so the database stays alive through readback.
  if (process.platform !== 'win32') process.on('SIGUSR2', interrupt);
  function stop() {
    clearInterval(interval);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    if (process.platform !== 'win32') process.removeListener('SIGUSR2', interrupt);
    return { minimumFreeMiB, minimumObservedMiB: Number.isFinite(minimumObservedMiB) ? minimumObservedMiB : null,
      largestDropMiB, stopThresholdMiB: minimumFreeMiB + largestDropMiB, stopReason: controller.signal.reason ?? null };
  }
  return {
    signal: controller.signal,
    stop,
    async finish() {
      clearInterval(interval);
      await probeInProgress;
      await probe();
      return stop();
    },
  };
}
