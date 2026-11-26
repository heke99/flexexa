import assert from 'node:assert/strict';

export const pendingLoadLimit = 400;

export function capacityAdmission(limit = pendingLoadLimit) {
  const windows = new Map();
  let yieldedAtCapacity = false;

  return {
    shouldYield(inFlight, waitedForSchedule) {
      if (waitedForSchedule || inFlight < limit) {
        yieldedAtCapacity = false;
        return false;
      }
      if (yieldedAtCapacity) return false;
      yieldedAtCapacity = true;
      return true;
    },
    record(offsetMs, admissionLagMs, inFlight, yielded) {
      const minute = Math.floor(offsetMs / 60_000) + 1;
      if (!windows.has(minute)) windows.set(minute, { minute, scheduled: 0, admitted: 0, finished: 0, dropped: 0,
        capacityYields: 0, admittedAfterYield: 0, maxAdmissionLagMs: 0 });
      const sample = windows.get(minute);
      sample.scheduled += 1;
      if (yielded) sample.capacityYields += 1;
      if (inFlight >= limit) sample.dropped += 1;
      else {
        sample.admitted += 1;
        if (yielded) sample.admittedAfterYield += 1;
      }
      sample.maxAdmissionLagMs = Math.max(sample.maxAdmissionLagMs, admissionLagMs);
      return sample;
    },
    summary() {
      const byScheduledMinute = [...windows.values()].map(sample => ({ ...sample,
        maxAdmissionLagMs: Math.round(sample.maxAdmissionLagMs * 10) / 10 }));
      assert.ok(byScheduledMinute.every(row => row.scheduled === row.admitted + row.dropped && row.admitted === row.finished),
        'Every scheduled event must be accounted for and every admitted event must finish');
      const sum = field => byScheduledMinute.reduce((total, row) => total + row[field], 0);
      return { admitted: sum('admitted'), finished: sum('finished'),
        droppedByScheduledMinute: Object.fromEntries(byScheduledMinute.filter(row => row.dropped).map(row => [row.minute, row.dropped])),
        admissionByScheduledMinute: byScheduledMinute };
    },
  };
}
