import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { capacityTimings } from './capacity-timings.mjs';

const source = 'opaque:capacity-operator-cdr';
const startsAt = Date.UTC(2026, 9, 24, 11);
const originalWh = 5_000;
const positiveMinor = 350;
const negativeMinor = -25;
const correctedWh = 50;
const correctedMinor = -3;

export function expectedEnduranceOperatorCdr(intervals, fleetCompanies) {
  const evenIntervals = Math.ceil(intervals / 2);
  const firstWh = intervals * originalWh + intervals * (intervals - 1) / 2;
  const firstCost = evenIntervals * positiveMinor + (intervals - evenIntervals) * negativeMinor;
  const currentWh = firstWh + intervals * correctedWh;
  const currentCost = firstCost + intervals * correctedMinor;
  return {
    originals: intervals, corrections: intervals, replays: intervals, rejected: 3 * intervals,
    documents: intervals, revisions: 2 * intervals, accounts: Math.min(intervals, fleetCompanies),
    currentWh, currentCostExcludingVatMinor: currentCost,
    historyWh: firstWh + currentWh, historyCostExcludingVatMinor: firstCost + currentCost,
  };
}

export async function measureEnduranceOperatorCdr({
  db, importChargingEvidence, accountIds, foreignAccountId, durationSeconds, intervalSeconds, signal, started,
}) {
  const timings = capacityTimings(true);
  const planned = Math.ceil(durationSeconds / intervalSeconds);
  const expected = new Map();
  let attempted = 0, originals = 0, corrections = 0, replays = 0, rejected = 0;
  let completed = 0, missed = 0, failedStage = null;

  for (let interval = 0; interval < planned && !signal.aborted; interval += 1) {
    const scheduled = started + interval * intervalSeconds * 1_000;
    const wait = scheduled - performance.now();
    if (wait > 0) await delay(wait, undefined, { signal }).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
    if (signal.aborted) break;
    if (performance.now() >= Math.min(started + durationSeconds * 1_000, scheduled + intervalSeconds * 1_000)) {
      missed += 1;
      continue;
    }
    attempted += 1;
    const startedImport = performance.now();
    const accountId = accountIds[interval % accountIds.length];
    const sums = expected.get(accountId) ?? {
      account_id: accountId, documents: 0, revisions: 0, corrected: 0,
      current_wh: 0, current_cost: 0, history_wh: 0, history_cost: 0,
    };
    const first = {
      accountId, source, channel: 'public', externalReference: `capacity-operator-${interval}`,
      sourceRevisionReference: 'original', verificationReference: 'synthetic-reviewed-operator-fixture',
      expectedRevision: 0, startsAt, endsAt: startsAt + 3_600_000, currency: 'SEK',
      energyWh: originalWh + interval, publicCostExcludingVatMinor: interval % 2 === 0 ? positiveMinor : negativeMinor,
    };
    const correction = {
      ...first, sourceRevisionReference: 'correction', expectedRevision: 1,
      energyWh: first.energyWh + correctedWh, publicCostExcludingVatMinor: first.publicCostExcludingVatMinor + correctedMinor,
    };
    let stage = 'original';
    try {
      const original = await importChargingEvidence(db, first);
      assert.deepEqual([original.revision, original.currentRevision, original.replayed], [1, 1, false]);
      originals += 1;
      sums.documents += 1;
      sums.revisions += 1;
      sums.current_wh += first.energyWh;
      sums.current_cost += first.publicCostExcludingVatMinor;
      sums.history_wh += first.energyWh;
      sums.history_cost += first.publicCostExcludingVatMinor;
      expected.set(accountId, sums);

      stage = 'correction';
      assert.deepEqual(await importChargingEvidence(db, correction),
        { evidenceId: original.evidenceId, revision: 2, currentRevision: 2, replayed: false });
      corrections += 1;
      sums.revisions += 1;
      sums.corrected += 1;
      sums.current_wh += correction.energyWh - first.energyWh;
      sums.current_cost += correction.publicCostExcludingVatMinor - first.publicCostExcludingVatMinor;
      sums.history_wh += correction.energyWh;
      sums.history_cost += correction.publicCostExcludingVatMinor;

      stage = 'replay';
      assert.deepEqual(await importChargingEvidence(db, first),
        { evidenceId: original.evidenceId, revision: 1, currentRevision: 2, replayed: true });
      replays += 1;
      stage = 'rejections';
      for (const [input, message] of [
        [{ ...first, accountId: foreignAccountId }, 'CHARGING_EVIDENCE_ACCOUNT_CONFLICT'],
        [{ ...first, energyWh: first.energyWh + 1 }, 'CHARGING_EVIDENCE_PAYLOAD_CONFLICT'],
        [{ ...first, sourceRevisionReference: 'stale' }, 'CHARGING_EVIDENCE_REVISION_CONFLICT'],
      ]) {
        await assert.rejects(importChargingEvidence(db, input), { message });
        rejected += 1;
      }
      completed += 1;
      timings.add(performance.now() - startedImport);
    } catch {
      failedStage = stage;
      break;
    }
  }

  const { rows } = await db.transaction('worker', client => client.query(`
    SELECT h.account_id, count(DISTINCT h.id)::int AS documents, count(*)::int AS revisions,
      count(*) FILTER (WHERE h.current_revision=2 AND r.revision=2)::int AS corrected,
      sum(r.energy_wh) FILTER (WHERE r.revision=h.current_revision)::bigint AS current_wh,
      sum(r.public_cost_excluding_vat_minor) FILTER (WHERE r.revision=h.current_revision)::bigint AS current_cost,
      sum(r.energy_wh)::bigint AS history_wh, sum(r.public_cost_excluding_vat_minor)::bigint AS history_cost
    FROM charging_subscription.charging_evidence h
    JOIN charging_subscription.charging_evidence_revisions r ON r.account_id=h.account_id AND r.evidence_id=h.id
    WHERE h.source=$1 GROUP BY h.account_id ORDER BY h.account_id
  `, [source]));
  const reconciled = rows.map(row => ({
    ...row, current_wh: Number(row.current_wh), current_cost: Number(row.current_cost),
    history_wh: Number(row.history_wh), history_cost: Number(row.history_cost),
  }));
  const matches = reconciled.length === expected.size && reconciled.every(row => {
    const expectedRow = expected.get(row.account_id);
    return expectedRow && Object.keys(expectedRow).every(field => row[field] === expectedRow[field]);
  });
  const sum = field => reconciled.reduce((total, row) => total + row[field], 0);
  return {
    cadenceSeconds: intervalSeconds, planned, attempted, completed, missed, unreached: planned - missed - attempted,
    originals, corrections, replays, rejected, failedStage, p95Ms: timings.percentile(0.95),
    reconciled: matches, documents: sum('documents'), revisions: sum('revisions'), accounts: reconciled.length,
    currentWh: sum('current_wh'), currentCostExcludingVatMinor: sum('current_cost'),
    historyWh: sum('history_wh'), historyCostExcludingVatMinor: sum('history_cost'),
    allImportsCompleted: !signal.aborted && completed === planned && matches,
  };
}
