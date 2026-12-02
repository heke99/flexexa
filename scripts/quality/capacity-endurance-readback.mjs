import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { capacityLoadSchedule, capacityTelemetrySchedule, enduranceReconnect, enduranceSegments } from './capacity-load-schedule.mjs';
import { httpSamplesMeetThresholds } from './capacity-mixed-routes.mjs';
import { profile } from './capacity-profile.mjs';

const [directory, revision] = process.argv.slice(2);
if (process.argv.length !== 4 || !/^[a-f0-9]{40}$/.test(revision)) {
  throw Error('Usage: node scripts/quality/capacity-endurance-readback.mjs <run-directory> <charging-revision>');
}

async function read(name) {
  try {
    return await readFile(join(directory, name), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const statusText = await read('final.json');
if (statusText === null) {
  console.log(JSON.stringify({ complete: false, accepted: false, reason: 'FINAL_STATUS_UNAVAILABLE' }));
  process.exitCode = 3;
} else {
  const status = JSON.parse(statusText);
  const nativeText = await read('native.jsonl') ?? '';
  const rows = nativeText.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const result = rows.find(row => row.scope === 'local_loopback_native_postgres' && row.phase === 'endurance');
  const duration = profile.load.enduranceSeconds;
  const segments = enduranceSegments(duration);
  const reconnect = enduranceReconnect(segments);
  const expectedHttp = capacityLoadSchedule(segments, 'apiRequestsPerSecond').planned;
  const telemetrySchedule = capacityTelemetrySchedule(segments, reconnect);
  const expectedTelemetry = telemetrySchedule.planned;
  const telemetryBySource = {};
  for (const { phase, planned } of telemetrySchedule.windows) {
    const source = phase + '_observation';
    telemetryBySource[source] = (telemetryBySource[source] ?? 0) + planned;
  }
  const http = result?.readSamples?.[0];
  const telemetry = result?.telemetry?.samples?.[0];
  const reconciled = result?.telemetry?.reconciliation;
  const load = result?.endurance;
  const failures = [];
  function requireCheck(condition, code) {
    if (!condition) failures.push(code);
  }

  requireCheck(status.status === 'finished' && status.dockerExit === 0 && status.guardStopReason === null, 'SUPERVISOR');
  requireCheck(Number.isInteger(status.elapsedSeconds) && status.elapsedSeconds >= duration
    && status.reportBytes === Buffer.byteLength(nativeText) && status.reportBytes > 0, 'FINAL_REPORT_INTEGRITY');
  requireCheck(rows.length === 1 && result?.scenario === 'concentrated' && result.revision === revision &&
    result.fixtureVehicles === profile.vehicleCapacityMinimum, 'CANDIDATE_SCOPE');
  requireCheck(load?.scheduleCompleted === true && http?.scheduledSeconds === duration &&
    telemetry?.scheduledSeconds === duration && load.reconnect?.additionalEvents === reconnect.additionalEvents, 'SCHEDULE');
  requireCheck(http?.plannedRequests === expectedHttp && http.requests === expectedHttp, 'HTTP_TOTAL');
  requireCheck(result?.readThresholdsPassed === true && ['normal', 'peak'].every(phase =>
    http?.routeSamplesByPhase?.[phase]?.length > 0) && httpSamplesMeetThresholds(result.readSamples), 'HTTP_THRESHOLDS');
  requireCheck(http?.routeSamples?.length > 0 && http.routeSamples.every(route =>
    route.wrongPayload === 0 && route.unauthorizedSuccess === 0), 'HTTP_ACCESS_AND_PAYLOADS');
  requireCheck(telemetry?.planned === expectedTelemetry && telemetry.scheduled === expectedTelemetry &&
    telemetry.committed === expectedTelemetry && telemetry.allObservationsCommitted === true, 'TELEMETRY_TOTAL');
  requireCheck(telemetry?.committedBySource && Object.keys(telemetry.committedBySource).length === Object.keys(telemetryBySource).length
    && Object.entries(telemetryBySource).every(([source, count]) => telemetry.committedBySource[source] === count),
  'TELEMETRY_BY_SOURCE');
  requireCheck(reconciled?.incorrectRows === 0 && reconciled.storedEnergyWh === reconciled.expectedEnergyWh &&
    reconciled.history?.available === true && reconciled.history.exactReplayDeduplicated === true &&
    reconciled.history.lateObservationRetained === true && reconciled.history.conflictingReplayExcluded === true, 'TELEMETRY_READBACK');
  // The native refresh precheck reconciles its initial, retained late, and current observation separately.
  requireCheck(reconciled?.history?.observations === expectedTelemetry + 3, 'TELEMETRY_HISTORY_TOTAL');
  requireCheck(load?.storagePlan?.fitsStorageBudget === true && load.storage?.stopReason === null &&
    !load.readbackError, 'STORAGE_AND_READBACK');
  requireCheck(load?.planWorkload?.allIntervalsCompleted === true, 'PLAN_JOBS');
  requireCheck(load?.reportWorkload?.allReportsCompleted === true, 'REPORTS');
  requireCheck(load?.operatorCdrWorkload?.allImportsCompleted === true, 'OPERATOR_CDR');
  requireCheck(load?.billingWorkload?.allBillingCompleted === true, 'BILLING_JOBS');

  console.log(JSON.stringify({ complete: status.status === 'finished', accepted: failures.length === 0,
    failures, expectedHttp, expectedTelemetry, chargingRevision: result?.revision ?? null,
    reportedHttp: http?.requests ?? null, reportedTelemetry: telemetry?.committed ?? null,
    reportedTelemetryBySource: telemetry?.committedBySource ?? null,
    reportedHistoryRows: reconciled?.history?.observations ?? null,
    droppedHttp: http ? http.requests - http.admitted : null,
    minFreeMiB: load?.storage?.minimumObservedMiB ?? null }));
  if (failures.length > 0) process.exitCode = 2;
}
