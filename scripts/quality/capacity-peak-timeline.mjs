import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks';
import { percentile } from './capacity-timings.mjs';

const stages = new Set([
  'api-pool:pool-wait', 'telemetry-pool:pool-wait', 'api-pool:connection-hold',
  'telemetry-pool:connection-hold', 'vehicle-search-page:vehicle-search-query',
  'partner-vehicles:advisory-lock', 'partner-vehicles:pool-wait',
  'partner-vehicles:identity-lock-exclusive', 'partner-vehicles:identity-lock-shared', 'rate:rate-limit',
]);
const round = value => Number(value.toFixed(2));
const telemetryConnectionErrors = new Map([
  ['timeout exceeded when trying to connect', 'POOL_ACQUIRE_TIMEOUT'],
  ['Connection terminated due to connection timeout', 'CONNECT_TIMEOUT'],
  ['Connection terminated unexpectedly', 'CONNECTION_TERMINATED'],
]);

function telemetryTimelineFailure(error) {
  const code = error?.code;
  if (code === 'ETIMEDOUT' || code === 'ECONNRESET') return code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code)) return `SQLSTATE_${code}`;
  return telemetryConnectionErrors.get(error?.message) ?? 'UNCLASSIFIED';
}

const cpuStats = async () => {
  try {
    const raw = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8');
    return Object.fromEntries(raw.trim().split('\n').map(line => {
      const [key, value] = line.split(/\s+/u);
      return [key, Number(value)];
    }));
  } catch (error) {
    if (['ENOENT', 'EACCES'].includes(error.code)) return null;
    throw error;
  }
};

async function databaseWaits(monitor) {
  const { rows } = await monitor.query(`
    SELECT application_name AS pool, state, wait_event_type AS type, wait_event AS event,
      CASE WHEN state='active' THEN CASE
        WHEN query LIKE '%rate_limits%' THEN 'rate'
        WHEN query LIKE '%energy_vehicle_shadows%' THEN 'shadow'
        WHEN query LIKE '%pg_advisory_xact_lock%' THEN 'advisory'
        WHEN query LIKE '%regexp_replace%' THEN 'vehicle-search'
        WHEN query='COMMIT' THEN 'commit'
        ELSE 'other'
      END END AS stage, count(*)::int AS connections
    FROM pg_stat_activity
    WHERE datname=current_database() AND application_name IN ('capacity-api','capacity-telemetry')
    GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5
  `);
  return rows;
}

export function capacityPeakTimeline(pool, telemetryPool, monitor, { durationSeconds = 600 } = {}) {
  const eventLoop = monitorEventLoopDelay({ resolution: 10 });
  const sampleLimit = 2_048;
  const maximumWindows = durationSeconds + 30;
  const windows = [];
  const requestAuth = new AsyncLocalStorage();
  let gcCalls = 0, gcTotal = 0, gcMax = 0;
  const observer = new PerformanceObserver(list => {
    for (const { duration } of list.getEntries()) {
      gcCalls += 1;
      gcTotal += duration;
      gcMax = Math.max(gcMax, duration);
    }
  });
  let started, last, lastCpu, lastUtilization, lastCgroup, timer, inFlight;
  let metrics, startedHttp, finishedHttp, maxLaunchLag, maxPending, telemetryFailures, authRejections, authVerificationFailures;
  const reset = () => {
    metrics = new Map();
    startedHttp = 0;
    finishedHttp = new Map();
    maxLaunchLag = 0;
    maxPending = 0;
    telemetryFailures = {};
    authRejections = {};
    authVerificationFailures = {};
  };
  const add = (map, key, elapsed) => {
    if (!map.has(key)) map.set(key, { calls: 0, maximum: 0, values: [] });
    const sample = map.get(key);
    sample.calls += 1;
    sample.maximum = Math.max(sample.maximum, elapsed);
    if (sample.values.length < sampleLimit) sample.values.push(elapsed);
  };
  const summarize = map => Object.fromEntries([...map].map(([key, data]) => [key, {
    calls: data.calls, sampled: data.values.length,
    p95Ms: round(percentile(data.values, 0.95)), maxMs: round(data.maximum),
  }]));
  const poolState = target => ({ total: target.totalCount, idle: target.idleCount, waiting: target.waitingCount });
  reset();

  function snapshot(final = false) {
    const now = performance.now();
    const cpu = process.cpuUsage(lastCpu);
    const utilization = performance.eventLoopUtilization(lastUtilization);
    const window = {
      fromMs: round(last - started), toMs: round(now - started),
      nodeCpuMs: round((cpu.user + cpu.system) / 1_000),
      nodeEventLoopUtilization: round(utilization.utilization),
      nodeEventLoopP95Ms: round(eventLoop.percentile(95) / 1_000_000),
      nodeEventLoopMaxMs: round(eventLoop.max / 1_000_000),
      gc: { calls: gcCalls, sumMs: round(gcTotal), maxMs: round(gcMax) },
      pools: { api: poolState(pool), telemetry: poolState(telemetryPool) },
      http: { arrivals: startedHttp, maxInFlightAtArrival: maxPending, maxLaunchLagMs: round(maxLaunchLag),
        finished: summarize(finishedHttp) },
      telemetryFailures,
      authRejections,
      authVerificationFailures,
      stages: summarize(metrics),
    };
    last = now;
    lastCpu = process.cpuUsage();
    lastUtilization = performance.eventLoopUtilization();
    eventLoop.reset();
    gcCalls = gcTotal = gcMax = 0;
    reset();
    if (windows.length >= maximumWindows) return;
    windows.push(window);
    // The final row may be shorter than one second and still captures drained requests.
    inFlight = Promise.allSettled([cpuStats(), ...(final ? [] : [databaseWaits(monitor)])]).then(([cgroup, waits]) => {
      if (cgroup.status === 'fulfilled' && cgroup.value) {
        if (lastCgroup) window.cgroup = Object.fromEntries(
          ['usage_usec', 'nr_periods', 'nr_throttled', 'throttled_usec']
            .map(key => [key, cgroup.value[key] - lastCgroup[key]]));
        lastCgroup = cgroup.value;
      }
      if (waits) window.postgres = waits.status === 'fulfilled' ? waits.value : { error: waits.reason?.code ?? 'SAMPLE_FAILED' };
      inFlight = null;
    });
  }

  return {
    async start() {
      lastCgroup = await cpuStats();
      started = last = performance.now();
      lastCpu = process.cpuUsage();
      lastUtilization = performance.eventLoopUtilization();
      observer.observe({ entryTypes: ['gc'] });
      eventLoop.enable();
      timer = setInterval(() => { if (!inFlight) snapshot(); }, 1_000);
      timer.unref();
    },
    capture(group, name, elapsed) {
      const key = group + ':' + name;
      if (started !== undefined && stages.has(key)) add(metrics, key, elapsed);
    },
    arrival(lag, pending) {
      startedHttp += 1;
      maxPending = Math.max(maxPending, pending);
      maxLaunchLag = Math.max(maxLaunchLag, lag);
    },
    finish(route, elapsed) { add(finishedHttp, route, elapsed); },
    telemetryFailure(error) {
      const cause = telemetryTimelineFailure(error);
      telemetryFailures[cause] = (telemetryFailures[cause] ?? 0) + 1;
    },
    authRejected(cause) {
      if (started === undefined) return;
      authRejections[cause] = (authRejections[cause] ?? 0) + 1;
    },
    observeAuth(listener, auth) {
      const [handleRequest] = listener.listeners('request');
      listener.removeListener('request', handleRequest);
      listener.on('request', (request, response) => {
        requestAuth.run({ verified: 0 }, () => handleRequest.call(listener, request, response));
      });
      const verify = auth.verify.bind(auth);
      auth.verify = async token => {
        const request = requestAuth.getStore();
        // The partner route verifies the Authorization bearer first, then the
        // partner proof after the quota check. Other routes verify only once.
        const check = request && (++request.verified === 1 ? 'authorization' : 'partnerProof');
        try {
          return await verify(token);
        } catch (error) {
          if (started !== undefined && check && error?.status === 401) {
            authVerificationFailures[check] = (authVerificationFailures[check] ?? 0) + 1;
          }
          throw error;
        }
      };
    },
    async stop() {
      clearInterval(timer);
      await inFlight;
      snapshot(true);
      await inFlight;
      observer.disconnect();
      eventLoop.disable();
      started = undefined;
      return windows;
    },
  };
}
