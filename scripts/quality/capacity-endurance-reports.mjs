import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { capacityTimings } from './capacity-timings.mjs';

const csvHeader = 'period,valuta,bevis_id,revision,start_utc,slut_utc,energi_wh,kostnad_exkl_moms_ore';

export function expectedEnduranceReportExports(intervals) {
  // The first company exports two pages of 48 vehicle entries, 60 extra entries and one credit.
  return {
    detailPages: 2 * intervals, reconciledRows: 109 * intervals,
    reconciledEnergyWh: 364_570 * intervals, reconciledCostExcludingVatMinor: 18_807 * intervals,
  };
}

export async function measureEnduranceReports({
  request, actors, makeRoamingCsvPart, durationSeconds, intervalSeconds, signal, started,
}) {
  const { billing, driver, foreign } = actors;
  const { period: expectedPeriod, exportRows } = billing.tenant.roamingCost;
  const path = 'roaming-cost-periods/' + expectedPeriod.month;
  const expectedLines = exportRows.map(row => [
    expectedPeriod.month, expectedPeriod.currency, row.evidenceId, row.revision,
    new Date(Number(row.startsAt)).toISOString(), new Date(Number(row.endsAt)).toISOString(),
    row.energyWh, row.publicCostExcludingVatMinor,
  ].join(','));
  const timings = capacityTimings(true);
  const planned = Math.ceil(durationSeconds / intervalSeconds);
  let attempted = 0, accepted = 0, completed = 0, missed = 0, pages = 0, denied = 0, failedStage = null;
  for (let interval = 0; interval < planned && !signal.aborted; interval += 1) {
    const scheduled = started + interval * intervalSeconds * 1_000;
    const wait = scheduled - performance.now();
    if (wait > 0) await delay(wait, undefined, { signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
    if (signal.aborted) break;
    const deadline = Math.min(started + durationSeconds * 1_000, scheduled + intervalSeconds * 1_000);
    if (performance.now() >= deadline) {
      missed += 1;
      continue;
    }
    attempted += 1;
    const admittedAt = performance.now();
    let stage = 'period';
    try {
      const response = await request(billing, 'roaming-cost-periods?limit=1', { signal });
      assert.equal(response.status, 200);
      assert.equal(response.body.items.length, 1);
      const [{ closedAt, ...period }] = response.body.items;
      assert.deepEqual(period, expectedPeriod);
      assert.ok(Number.isFinite(Date.parse(closedAt)));
      accepted += 1;
      stage = 'export';
      const previousPages = pages;
      const part = await makeRoamingCsvPart({
        api: { request: async resource => {
          const page = await request(billing, resource, { signal });
          assert.equal(page.status, 200);
          pages += 1;
          return page.body;
        } },
        path, period: { ...period, closedAt }, current: () => !signal.aborted, signal,
      });
      assert.ok(pages - previousPages >= 2, 'Report fixture must exercise pagination');
      assert.equal(part.next, null);
      assert.equal(part.fileName, `flexexa-roaming-${period.month}.csv`);
      assert.equal(part.count, BigInt(expectedLines.length));
      assert.equal(part.text, [csvHeader, ...expectedLines, ''].join('\r\n'));
      if (denied === 0) {
        stage = 'authorization';
        for (const actor of [driver, foreign]) {
          const response = await request(actor, path + '?limit=100', { account: billing.tenant.id, signal });
          assert.equal(response.status, 403);
          assert.equal(response.body.error, 'FORBIDDEN');
          denied += 1;
        }
      }
      completed += 1;
      timings.add(performance.now() - admittedAt);
    } catch {
      failedStage = stage;
      break;
    }
  }
  return {
    cadenceSeconds: intervalSeconds, planned, attempted, accepted, completed, missed, unreached: planned - attempted - missed,
    detailPages: pages, expectedDenials: 2, observedDenials: denied,
    reconciledRows: completed * expectedLines.length,
    reconciledEnergyWh: completed * Number(expectedPeriod.publicEnergyWh),
    reconciledCostExcludingVatMinor: completed * Number(expectedPeriod.publicCostExcludingVatMinor),
    failedStage, allReportsCompleted: !signal.aborted && completed === planned && denied === 2,
    p95Ms: timings.percentile(0.95), latencyMethod: 'bounded_hdr_3_significant_figures',
  };
}
