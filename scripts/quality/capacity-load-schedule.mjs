import assert from 'node:assert/strict';
import { profile } from './capacity-profile.mjs';

// The full run replaces ten minutes of normal traffic at the midpoint of the day.
export function enduranceSegments(durationSeconds, peakStartSeconds, peakSeconds) {
  const full = durationSeconds === profile.load.enduranceSeconds;
  if (full) {
    assert.ok(peakStartSeconds === undefined && peakSeconds === undefined,
      'The full endurance run uses the profile peak at the midpoint');
    peakStartSeconds = durationSeconds / 2;
    peakSeconds = profile.load.peak.durationSeconds;
  } else if (peakStartSeconds === undefined && peakSeconds === undefined) {
    return [{ phase: 'normal', startSeconds: 0, durationSeconds }];
  }
  assert.ok(Number.isInteger(peakStartSeconds) && peakStartSeconds >= 0
    && Number.isInteger(peakSeconds) && peakSeconds > 0 && peakSeconds < durationSeconds
    && peakSeconds <= profile.load.peak.durationSeconds && peakStartSeconds + peakSeconds <= durationSeconds,
  'The endurance peak must be a whole-second window within the phase, with some normal traffic');
  return [
    { phase: 'normal', startSeconds: 0, durationSeconds: peakStartSeconds },
    { phase: 'peak', startSeconds: peakStartSeconds, durationSeconds: peakSeconds },
    { phase: 'normal', startSeconds: peakStartSeconds + peakSeconds,
      durationSeconds: durationSeconds - peakStartSeconds - peakSeconds },
  ].filter(segment => segment.durationSeconds > 0);
}

export function capacityLoadSchedule(segments, rateField) {
  const windows = new Map();
  let planned = 0;
  const rates = segments.map(segment => {
    const rate = profile.load[segment.phase][rateField];
    const end = segment.startSeconds + segment.durationSeconds;
    for (let start = segment.startSeconds; start < end;) {
      const minute = Math.floor(start / 60) + 1;
      const stop = Math.min(end, minute * 60);
      const count = (stop - start) * rate;
      const key = `${minute}:${segment.phase}`;
      if (windows.has(key)) windows.get(key).planned += count;
      else windows.set(key, { minute, phase: segment.phase, planned: count });
      planned += count;
      start = stop;
    }
    return { ...segment, rate };
  });
  return {
    planned,
    windows: [...windows.values()],
    *events() {
      for (const { phase, startSeconds, durationSeconds, rate } of rates) {
        for (let index = 0; index < durationSeconds * rate; index += 1) {
          yield { phase, offsetMs: startSeconds * 1_000 + index * 1_000 / rate };
        }
      }
    },
  };
}

export function enduranceReconnect(segments, seconds) {
  const duration = segments.at(-1).startSeconds + segments.at(-1).durationSeconds;
  const full = duration === profile.load.enduranceSeconds;
  const reconnect = profile.load.reconnect;
  assert.ok(!full || seconds === undefined, 'The full endurance run uses the contractual reconnect duration');
  if (seconds === undefined && !full) return null;
  const durationSeconds = full ? reconnect.durationSeconds : seconds;
  const peak = segments.find(segment => segment.phase === 'peak');
  const startSeconds = peak ? peak.startSeconds + peak.durationSeconds : 1;
  assert.ok(Number.isInteger(durationSeconds) && durationSeconds > 0
    && durationSeconds <= reconnect.durationSeconds && startSeconds + durationSeconds <= duration,
  'Endurance reconnect must fit after the peak or after the first normal second');
  return { startSeconds, durationSeconds,
    additionalEvents: durationSeconds * reconnect.additionalEvents / reconnect.durationSeconds };
}

export function capacityTelemetrySchedule(segments, reconnect) {
  const base = capacityLoadSchedule(segments, 'telemetryEventsPerSecond');
  if (!reconnect) return base;
  const { startSeconds, durationSeconds, additionalEvents } = reconnect;
  const rate = additionalEvents / durationSeconds;
  const end = startSeconds + durationSeconds;
  const windows = [...base.windows];
  for (let start = startSeconds; start < end;) {
    const minute = Math.floor(start / 60) + 1;
    const stop = Math.min(end, minute * 60);
    windows.push({ minute, phase: 'reconnect', planned: (stop - start) * rate });
    start = stop;
  }
  windows.sort((a, b) => a.minute - b.minute);
  return {
    planned: base.planned + additionalEvents,
    windows,
    *events() {
      let index = 0;
      const offset = () => startSeconds * 1_000 + index * 1_000 / rate;
      for (const event of base.events()) {
        while (index < additionalEvents && offset() < event.offsetMs) {
          yield { phase: 'reconnect', offsetMs: offset() };
          index += 1;
        }
        yield event;
      }
      while (index < additionalEvents) {
        yield { phase: 'reconnect', offsetMs: offset() };
        index += 1;
      }
    },
  };
}
