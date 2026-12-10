import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { capacityLoadSchedule, capacityTelemetrySchedule, enduranceReconnect, enduranceSegments } from './capacity-load-schedule.mjs';
import { mixedReadRouteContract, plannedMixedReadAttempts } from './capacity-mixed-routes.mjs';
import { profile } from './capacity-profile.mjs';
import { expectedEnduranceShadowWh } from './capacity-telemetry.mjs';
import { expectedEndurancePlanCoverage, verifiesEndurancePlanRecovery } from './capacity-endurance-plans.mjs';
import { verifiesEnduranceStorage, verifiesEnduranceStorageGuard } from './capacity-endurance.mjs';
import { expectedEnduranceOperatorCdr } from './capacity-endurance-operator-cdr.mjs';
import { expectedEnduranceReportExports } from './capacity-endurance-reports.mjs';
import { expectedEnduranceBillingIngress } from './capacity-endurance-billing.mjs';

const [directory, revision, scenario, implementationSha256, ...flags] = process.argv.slice(2);
const shortProfile = flags.includes('--short-780');
const digestRequired = shortProfile || flags.includes('--require-report-sha256');
if (new Set(flags).size !== flags.length || flags.some(flag => !['--require-report-sha256', '--short-780'].includes(flag))
  || !/^[a-f0-9]{40}$/.test(revision)
  || !['concentrated', 'distributed'].includes(scenario) || !/^[a-f0-9]{64}$/.test(implementationSha256)) {
  throw Error('Usage: node scripts/quality/capacity-endurance-readback.mjs <run-directory> <charging-revision> <concentrated|distributed> <implementation-sha256> [--require-report-sha256] [--short-780]');
}

const isCount = value => Number.isSafeInteger(value) && value >= 0;
const routeContract = mixedReadRouteContract();
const duration = shortProfile ? 780 : profile.load.enduranceSeconds;
const cadence = profile.load.enduranceWorkloadCadenceSeconds;
const expectedIntervals = Math.ceil(duration / cadence);
const utf8 = new TextDecoder('utf-8', { fatal: true });

function parseArtifact(bytes, parse) {
  try {
    return parse(utf8.decode(bytes));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return undefined;
  }
}

function validRoutes(rows, planned, admitted) {
  if (!Array.isArray(rows) || rows.length !== routeContract.length) return false;
  const byKey = new Map(rows.map(row => [row?.key, row]));
  const valid = routeContract.every(({ key, route, expectedStatus, expectedError }) => {
    const row = byKey.get(key);
    if (!row || row.route !== route || row.expectedStatus !== expectedStatus || row.expectedError !== expectedError
      || ![row.attempts, row.dropped, row.expectedOutcomes, row.unexpectedOutcomes].every(isCount)
      || row.attempts === 0 || !row.statuses || typeof row.statuses !== 'object' || Array.isArray(row.statuses)
      || !Object.values(row.statuses).every(isCount)
      || Object.values(row.statuses).reduce((sum, count) => sum + count, 0) + row.dropped !== row.attempts
      || row.expectedOutcomes + row.unexpectedOutcomes !== row.attempts
      || row.expectedOutcomes > (row.statuses[expectedStatus] ?? 0)
      || row.wrongPayload !== 0 || row.unauthorizedSuccess !== 0) return false;
    if (expectedError) {
      return row.unexpectedOutcomes === 0 && row.errorCodes?.[expectedError] === row.attempts;
    }
    return Number.isFinite(row.p95Ms) && row.p95Ms >= 0 && row.p95Ms <= profile.thresholds.criticalReadP95Ms
      && Number.isFinite(row.p99Ms) && row.p99Ms >= row.p95Ms
      && row.unexpectedOutcomes / row.attempts <= profile.thresholds.criticalReadUnexpectedErrorRatioMax;
  });
  return valid && rows.reduce((sum, row) => sum + row.attempts, 0) === planned
    && rows.reduce((sum, row) => sum + row.attempts - row.dropped, 0) === admitted;
}

function verifiesRouteTotals(total, normal, peak) {
  const normalByKey = new Map(normal.map(row => [row.key, row]));
  const peakByKey = new Map(peak.map(row => [row.key, row]));
  return total.every(row => {
    const usual = normalByKey.get(row.key), busy = peakByKey.get(row.key);
    const statuses = new Set([...Object.keys(row.statuses), ...Object.keys(usual.statuses), ...Object.keys(busy.statuses)]);
    return row.dropped === usual.dropped + busy.dropped
      && row.expectedOutcomes === usual.expectedOutcomes + busy.expectedOutcomes
      && [...statuses].every(status => (row.statuses[status] ?? 0)
        === (usual.statuses[status] ?? 0) + (busy.statuses[status] ?? 0));
  });
}

function completedWorkload(workload, completionFlag) {
  return workload?.cadenceSeconds === cadence && workload[completionFlag] === true && workload.failedStage === null
    && workload.planned === expectedIntervals && workload.attempted === expectedIntervals && workload.completed === expectedIntervals
    && workload.missed === 0 && workload.unreached === 0;
}

function verifiesHttpAdmission(sample, schedule) {
  const windows = sample?.admissionByScheduledMinute;
  const reportedDrops = sample?.droppedByScheduledMinute;
  if (!Array.isArray(windows) || windows.length !== schedule.windows.length
    || !reportedDrops || typeof reportedDrops !== 'object' || Array.isArray(reportedDrops)) return false;
  const expectedWindows = new Map(schedule.windows.map(({ minute, phase, planned }) => [`${minute}:${phase}`, planned]));
  const byPhase = new Map();
  const dropsByMinute = new Map();
  for (const row of windows) {
    const key = `${row?.minute}:${row?.phase}`;
    const planned = expectedWindows.get(key);
    if (planned === undefined || row.planned !== planned || row.scheduled !== planned || row.unreached !== 0
      || !isCount(row.admitted) || !isCount(row.dropped) || row.admitted + row.dropped !== planned
      || row.finished !== row.admitted) return false;
    expectedWindows.delete(key);
    const totals = byPhase.get(row.phase) ?? { admitted: 0, dropped: 0 };
    totals.admitted += row.admitted;
    totals.dropped += row.dropped;
    byPhase.set(row.phase, totals);
    if (row.dropped) dropsByMinute.set(row.minute, (dropsByMinute.get(row.minute) ?? 0) + row.dropped);
  }
  return [...byPhase].every(([phase, totals]) => {
    const reported = sample.admissionByPhase?.[phase];
    return reported?.admitted === totals.admitted && reported.dropped === totals.dropped;
  }) && Object.keys(reportedDrops).length === dropsByMinute.size
    && [...dropsByMinute].every(([minute, dropped]) => reportedDrops[minute] === dropped);
}

function verifiesTelemetryAdmission(samples, schedule, bySource) {
  if (!Array.isArray(samples) || samples.length !== 1) return false;
  const [sample] = samples;
  if (sample?.admitted !== schedule.planned || sample.finished !== schedule.planned || sample.dropped !== 0
    || !sample.failures || typeof sample.failures !== 'object' || Array.isArray(sample.failures)
    || Object.keys(sample.failures).length !== 0) return false;
  const withoutLoss = (receipt, planned) => receipt?.planned === planned && receipt.scheduled === planned
    && receipt.admitted === planned && receipt.finished === planned && receipt.dropped === 0 && receipt.unreached === 0;
  const phases = sample.admissionByPhase;
  if (!phases || Object.keys(phases).length !== Object.keys(bySource).length
    || !Object.entries(bySource).every(([source, count]) => withoutLoss(phases[source.replace(/_observation$/, '')], count))) return false;
  const windows = sample.admissionByScheduledMinute;
  if (!Array.isArray(windows) || windows.length !== schedule.windows.length) return false;
  const byMinuteAndPhase = new Map(windows.map(row => [`${row?.minute}:${row?.phase}`, row]));
  return schedule.windows.every(({ minute, phase, planned }) => withoutLoss(byMinuteAndPhase.get(`${minute}:${phase}`), planned));
}

function verifiesShortProfile(result, segments, reconnect) {
  const { endurance, connectionPools } = result ?? {};
  const reported = endurance?.segments;
  return result?.profiling === undefined && connectionPools?.api === 6 && connectionPools.telemetry === 4
    && endurance?.identity?.syntheticTokenLifetimeSeconds === 15
    && endurance.reconnect?.startSeconds === reconnect.startSeconds
    && endurance.reconnect.durationSeconds === reconnect.durationSeconds
    && Array.isArray(reported) && reported.length === segments.length
    && segments.every(({ phase, startSeconds, durationSeconds }, index) => {
      const segment = reported[index];
      return segment?.phase === phase && segment.startSeconds === startSeconds && segment.durationSeconds === durationSeconds
        && segment.apiRequestsPerSecond === profile.load[phase].apiRequestsPerSecond
        && segment.telemetryEventsPerSecond === profile.load[phase].telemetryEventsPerSecond;
    });
}

function verifiesShortStorage(endurance) {
  const footprint = endurance?.postgresStorageAtReadback;
  return verifiesEnduranceStorageGuard(endurance) && isCount(endurance.startingFreeMiB)
    && endurance.startingFreeMiB >= endurance.storage.minimumObservedMiB
    && isCount(endurance.telemetryRelationBytes) && endurance.telemetryRelationBytes > 0
    && isCount(footprint?.databaseBytes) && footprint.databaseBytes >= endurance.telemetryRelationBytes
    && isCount(footprint.walBytes) && isCount(footprint.cumulativeTempBytes);
}

async function read(name) {
  try {
    return await readFile(join(directory, name));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function rejectArtifact(reason, complete = false, exit = 2) {
  console.log(JSON.stringify({ complete, accepted: false, reason }));
  process.exitCode = exit;
}

async function verify() {
  const statusBytes = await read('final.json');
  if (statusBytes === null) return rejectArtifact('FINAL_STATUS_UNAVAILABLE', false, 3);
  const status = parseArtifact(statusBytes, JSON.parse);
  if (!status || typeof status !== 'object' || Array.isArray(status)) return rejectArtifact('FINAL_STATUS_INVALID');
  const nativeBytes = await read('native.jsonl');
  if (nativeBytes === null || nativeBytes.length === 0) {
    return rejectArtifact('NATIVE_REPORT_UNAVAILABLE', status.status === 'finished');
  }
  const rows = parseArtifact(nativeBytes, text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
  if (!rows || rows.length === 0 || !rows.every(row => row && typeof row === 'object' && !Array.isArray(row))) {
    return rejectArtifact('NATIVE_REPORT_INVALID', status.status === 'finished');
  }
  const reportSha256 = createHash('sha256').update(nativeBytes).digest('hex');
  const result = rows.find(row => row.scope === 'local_loopback_native_postgres' && row.phase === 'endurance');
  const segments = shortProfile ? enduranceSegments(duration, 60, profile.load.peak.durationSeconds) : enduranceSegments(duration);
  const reconnect = enduranceReconnect(segments, shortProfile ? profile.load.reconnect.durationSeconds : undefined);
  const httpSchedule = capacityLoadSchedule(segments, 'apiRequestsPerSecond');
  const routeAttempts = plannedMixedReadAttempts(httpSchedule);
  const expectedHttp = httpSchedule.planned;
  const telemetrySchedule = capacityTelemetrySchedule(segments, reconnect);
  const expectedTelemetry = telemetrySchedule.planned;
  // The native refresh precheck reconciles its initial, retained late, and current observation separately.
  const expectedHistoryRows = expectedTelemetry + 3;
  const expectedShadowWh = expectedEnduranceShadowWh(telemetrySchedule, profile.vehicleCapacityMinimum);
  const telemetryBySource = {};
  for (const { phase, planned } of telemetrySchedule.windows) {
    const source = phase + '_observation';
    telemetryBySource[source] = (telemetryBySource[source] ?? 0) + planned;
  }
  const http = result?.readSamples?.[0];
  const telemetry = result?.telemetry?.samples?.[0];
  const reconciled = result?.telemetry?.reconciliation;
  const load = result?.endurance;
  const expectedFleetTenants = profile.scenarios[scenario].fleetTenants;
  const fleetMatches = result?.vehicleAccess?.fleetTenants === expectedFleetTenants;
  const failures = [];
  function requireCheck(condition, code) {
    if (!condition) failures.push(code);
  }

  requireCheck(status.status === 'finished' && status.dockerExit === 0 && status.guardStopReason === null, 'SUPERVISOR');
  // Previously started supervisors recorded only the byte count.
  const digestMatches = (!digestRequired && status.reportSha256 === undefined) || status.reportSha256 === reportSha256;
  requireCheck(Number.isInteger(status.elapsedSeconds) && status.elapsedSeconds >= duration
    && status.reportBytes === nativeBytes.length && digestMatches, 'FINAL_REPORT_INTEGRITY');
  requireCheck(rows.length === 1 && result?.scenario === scenario && result.revision === revision &&
    result.fixtureVehicles === profile.vehicleCapacityMinimum, 'CANDIDATE_SCOPE');
  requireCheck(fleetMatches, 'FLEET_TENANTS');
  requireCheck(result?.implementationSha256 === implementationSha256, 'IMPLEMENTATION_FINGERPRINT');
  requireCheck(load?.scheduleCompleted === true && http?.scheduledSeconds === duration &&
    telemetry?.scheduledSeconds === duration && load.reconnect?.additionalEvents === reconnect.additionalEvents, 'SCHEDULE');
  if (shortProfile) requireCheck(verifiesShortProfile(result, segments, reconnect), 'SHORT_PROFILE');
  const httpTotalsMatch = result?.readSamples?.length === 1 && http?.plannedRequests === expectedHttp && http.requests === expectedHttp
    && isCount(http.admitted) && http.admitted <= expectedHttp && http.finished === http.admitted;
  const httpAdmissionMatches = verifiesHttpAdmission(http, httpSchedule);
  requireCheck(httpTotalsMatch, 'HTTP_TOTAL');
  requireCheck(httpAdmissionMatches, 'HTTP_ADMISSION');
  if (httpTotalsMatch && httpAdmissionMatches) {
    // The generator must admit every scheduled request. Response failures still use the per-route error budget.
    requireCheck(http.admitted === expectedHttp && Object.keys(http.droppedByScheduledMinute).length === 0, 'HTTP_SCHEDULE_LOSS');
  }
  const httpThresholds = result?.readThresholdsPassed === true && validRoutes(http?.routeSamples, expectedHttp, http?.admitted)
    && Object.keys(http?.routeSamplesByPhase ?? {}).length === 2
    && Object.keys(http?.admissionByPhase ?? {}).length === 2
    && ['normal', 'peak'].every(phase => {
      const expected = httpSchedule.windows.filter(window => window.phase === phase)
        .reduce((sum, window) => sum + window.planned, 0);
      const counts = http?.admissionByPhase?.[phase];
      return counts?.planned === expected && counts.scheduled === expected && counts.unreached === 0
        && isCount(counts.admitted) && isCount(counts.dropped) && counts.admitted + counts.dropped === expected
        && counts.finished === counts.admitted && validRoutes(http.routeSamplesByPhase[phase], expected, counts.admitted);
    })
    && http.admissionByPhase.normal.admitted + http.admissionByPhase.peak.admitted === http.admitted;
  requireCheck(httpThresholds, 'HTTP_THRESHOLDS');
  if (httpThresholds) {
    const { normal, peak } = http.routeSamplesByPhase;
    const matchesSchedule = (routes, counts) => routes.every(row => row.attempts === counts[row.key]);
    requireCheck(matchesSchedule(http.routeSamples, routeAttempts.total)
      && matchesSchedule(normal, routeAttempts.byPhase.normal)
      && matchesSchedule(peak, routeAttempts.byPhase.peak), 'HTTP_ROUTE_SCHEDULE');
    requireCheck(verifiesRouteTotals(http.routeSamples, normal, peak), 'HTTP_ROUTE_RECONCILIATION');
    if (shortProfile) {
      requireCheck(http.routeSamples.every(row => row.expectedStatus !== 200 || (row.statuses['401'] ?? 0) === 0),
        'HTTP_AUTH_REJECTIONS');
    }
  }
  requireCheck(telemetry?.planned === expectedTelemetry && telemetry.scheduled === expectedTelemetry &&
    telemetry.committed === expectedTelemetry && telemetry.allObservationsCommitted === true, 'TELEMETRY_TOTAL');
  requireCheck(verifiesTelemetryAdmission(result?.telemetry?.samples, telemetrySchedule, telemetryBySource), 'TELEMETRY_ADMISSION');
  requireCheck(telemetry?.committedBySource && Object.keys(telemetry.committedBySource).length === Object.keys(telemetryBySource).length
    && Object.entries(telemetryBySource).every(([source, count]) => telemetry.committedBySource[source] === count),
  'TELEMETRY_BY_SOURCE');
  requireCheck(reconciled?.incorrectRows === 0 && reconciled.shadowRows === profile.vehicleCapacityMinimum
    && isCount(expectedShadowWh) && reconciled.storedEnergyWh === expectedShadowWh
    && reconciled.expectedEnergyWh === expectedShadowWh &&
    reconciled.history?.available === true && reconciled.history.exactReplayDeduplicated === true &&
    reconciled.history.lateObservationRetained === true && reconciled.history.conflictingReplayExcluded === true, 'TELEMETRY_READBACK');
  requireCheck(reconciled?.history?.observations === expectedHistoryRows, 'TELEMETRY_HISTORY_TOTAL');
  requireCheck(shortProfile ? verifiesShortStorage(load) : verifiesEnduranceStorage(load, expectedHistoryRows), 'STORAGE_AND_READBACK');
  const plan = load?.planWorkload;
  const planComplete = plan?.cadenceSeconds === cadence && plan.plannedIntervals === expectedIntervals
    && plan.submitted === expectedIntervals && plan.completed === expectedIntervals
    && plan.missedIntervals === 0 && plan.failedStage === null && plan.scheduledComplete === true
    && plan.allIntervalsCompleted === true;
  requireCheck(planComplete, 'PLAN_JOBS');
  if (planComplete && fleetMatches && result.scenario === scenario) {
    requireCheck(Object.entries(expectedEndurancePlanCoverage(expectedIntervals, expectedFleetTenants))
      .every(([key, value]) => plan[key] === value), 'PLAN_COVERAGE');
    requireCheck(verifiesEndurancePlanRecovery(plan, expectedFleetTenants), 'PLAN_RECOVERY');
  }
  const reports = load?.reportWorkload;
  requireCheck(completedWorkload(reports, 'allReportsCompleted') && reports.accepted === reports.completed
    && reports.expectedDenials === 2 && reports.observedDenials === 2
    && Number.isFinite(reports.p95Ms) && reports.p95Ms >= 0
    && reports.latencyMethod === 'bounded_hdr_3_significant_figures'
    && Object.entries(expectedEnduranceReportExports(expectedIntervals)).every(([key, value]) => reports[key] === value),
  'REPORTS');
  const operatorCdr = load?.operatorCdrWorkload;
  const operatorCdrComplete = completedWorkload(operatorCdr, 'allImportsCompleted') && operatorCdr.reconciled === true;
  requireCheck(operatorCdrComplete && (!fleetMatches || result.scenario !== scenario
    || Object.entries(expectedEnduranceOperatorCdr(expectedIntervals, expectedFleetTenants))
      .every(([key, value]) => operatorCdr[key] === value)), 'OPERATOR_CDR');
  const billing = load?.billingWorkload;
  requireCheck(completedWorkload(billing, 'allBillingCompleted') && billing.reconciled === true
    && billing.denied === 2 && isCount(billing.accepted) && isCount(billing.processed)
    && billing.accepted === 2 * billing.completed && billing.processed === billing.accepted
    && billing.failureStates === billing.completed && billing.paidStates === billing.completed && billing.replays === billing.completed
    && billing.inbox?.total === billing.accepted && billing.inbox.processed === billing.processed
    && billing.inbox.invalid === 0
    && Object.entries(expectedEnduranceBillingIngress).every(([key, value]) => billing.ingress?.[key] === value)
    && isCount(billing.providerRetrievals) && billing.providerRetrievals >= billing.processed
    && Number.isFinite(billing.p95Ms) && billing.p95Ms >= 0, 'BILLING_JOBS');

  console.log(JSON.stringify({ complete: status.status === 'finished', accepted: failures.length === 0,
    ...(shortProfile ? { durationSeconds: duration } : {}),
    failures, expectedHttp, expectedTelemetry, reportSha256, chargingRevision: result?.revision ?? null,
    expectedScenario: scenario, reportedScenario: result?.scenario ?? null,
    expectedFleetTenants, reportedFleetTenants: result?.vehicleAccess?.fleetTenants ?? null,
    expectedImplementationSha256: implementationSha256, reportedImplementationSha256: result?.implementationSha256 ?? null,
    reportedHttp: http?.requests ?? null, reportedTelemetry: telemetry?.committed ?? null,
    reportedTelemetryBySource: telemetry?.committedBySource ?? null,
    expectedShadowWh, reportedShadowWh: reconciled?.storedEnergyWh ?? null,
    reportedHistoryRows: reconciled?.history?.observations ?? null,
    droppedHttp: http ? http.requests - http.admitted : null,
    minFreeMiB: load?.storage?.minimumObservedMiB ?? null }));
  if (failures.length > 0) process.exitCode = 2;
}

await verify();
