import assert from 'node:assert/strict';

export const pendingLoadLimit = 400;
const tenth = milliseconds => Math.round(milliseconds * 10) / 10;

export function capacityAdmission(limit = pendingLoadLimit, plannedWindows) {
  const emptyWindow = (minute, phase) => ({ minute, ...(phase ? { phase } : {}),
    scheduled: 0, admitted: 0, finished: 0, dropped: 0,
    capacityYields: 0, admittedAfterYield: 0, maxAdmissionLagMs: 0 });
  const windows = new Map(plannedWindows?.map(({ minute, phase, planned }) =>
    [`${minute}:${phase}`, { ...emptyWindow(minute, phase), planned }]));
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
    record(offsetMs, admissionLagMs, inFlight, yielded, phase) {
      const minute = Math.floor(offsetMs / 60_000) + 1;
      const key = phase ? `${minute}:${phase}` : minute;
      if (plannedWindows) assert.ok(windows.has(key), 'Work must use a planned minute and phase');
      else if (!windows.has(key)) windows.set(key, emptyWindow(minute, phase));
      const sample = windows.get(key);
      sample.scheduled += 1;
      if (yielded) sample.capacityYields += 1;
      if (inFlight >= limit) {
        sample.dropped += 1;
        const offsets = { scheduled: tenth(offsetMs), observed: tenth(offsetMs + admissionLagMs) };
        if (!sample.dropOffsetsMs) sample.dropOffsetsMs = { first: offsets, last: offsets };
        else sample.dropOffsetsMs.last = offsets;
      } else {
        sample.admitted += 1;
        if (yielded) sample.admittedAfterYield += 1;
      }
      sample.maxAdmissionLagMs = Math.max(sample.maxAdmissionLagMs, admissionLagMs);
      return sample;
    },
    summary() {
      const byScheduledMinute = [...windows.values()].map(sample => ({ ...sample,
        ...(plannedWindows ? { unreached: sample.planned - sample.scheduled } : {}),
        maxAdmissionLagMs: tenth(sample.maxAdmissionLagMs) }));
      assert.ok(byScheduledMinute.every(row => row.scheduled === row.admitted + row.dropped && row.admitted === row.finished),
        'Every scheduled event must be accounted for and every admitted event must finish');
      const sum = field => byScheduledMinute.reduce((total, row) => total + row[field], 0);
      const droppedByScheduledMinute = {};
      const admissionByPhase = {};
      for (const row of byScheduledMinute) {
        if (row.dropped) droppedByScheduledMinute[row.minute] = (droppedByScheduledMinute[row.minute] ?? 0) + row.dropped;
        if (plannedWindows) {
          assert.ok(row.unreached >= 0, 'Scheduled work must stay within the plan');
          const phase = admissionByPhase[row.phase] ??= { planned: 0, scheduled: 0, admitted: 0, finished: 0, dropped: 0, unreached: 0 };
          for (const key of Object.keys(phase)) phase[key] += row[key];
        }
      }
      return { admitted: sum('admitted'), finished: sum('finished'), droppedByScheduledMinute,
        admissionByScheduledMinute: byScheduledMinute,
        ...(plannedWindows ? { admissionByPhase } : {}) };
    },
  };
}
