import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { capacityTimings } from './capacity-timings.mjs';

const priceId = 'price_CapacityFixture';
const amountMinor = 16_600;
const providerSubscription = 'sub_CapacityFixture';
const providerInvoice = 'in_CapacityFixture';
const eventPrefix = 'evt_CapacityBilling_';
const role = 'capacity_billing_ingress';

export const expectedEnduranceBillingIngress = { role: 'charging_ingress', login: role, rls: true,
  can_insert: true, can_read: false, can_change_subscription: false };

export async function prepareEnduranceBilling({ pool, db, Database, postgresPool, Billing, webhooks, tenant }) {
  const destination = new URL(pool.options.connectionString);
  assert.ok(destination.protocol === 'postgres:' && destination.hostname === '127.0.0.1'
    && destination.port && !destination.search && !destination.hash, 'Billing requires the native fixture PostgreSQL');
  assert.match(destination.pathname, /^\/capacity_(concentrated|distributed)$/u);
  const password = randomUUID();
  await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${password}';
    GRANT charging_ingress TO ${role}`);
  destination.username = role;
  destination.password = password;
  const ingressPool = postgresPool(destination.href);
  ingressPool.options.max = 1;
  try {
    const ingressDb = new Database(ingressPool);
    const ingress = await ingressDb.transaction('ingress', async client => (await client.query(`
      SELECT current_user AS role, session_user AS login,
        row_security_active('charging_subscription.inbox') AS rls,
        has_table_privilege('charging_subscription.inbox','INSERT') AS can_insert,
        has_table_privilege('charging_subscription.inbox','SELECT') AS can_read,
        has_table_privilege('charging_subscription.subscriptions','UPDATE') AS can_change_subscription
    `)).rows[0]);
    assert.deepEqual(ingress, expectedEnduranceBillingIngress);
    const product = randomUUID(), order = randomUUID(), subscription = randomUUID();
    const starts = Math.floor(Date.now() / 1_000) - 86_400;
    const initialEnds = starts + 2 * 86_400;
    const paidEnds = starts + 30 * 86_400;
    const vehicle = tenant.vehicleIds.at(-1);
    await db.transaction('worker', async client => {
      await client.query(`INSERT INTO charging_subscription.products
        (id,name,kind,amount_minor,currency,terms_version,network_policy,stripe_price_id)
        VALUES($1,'Synthetic billing period','recurring',$2,'sek','capacity-fixture','capacity-fixture',$3)`,
      [product, amountMinor, priceId]);
      await client.query(`INSERT INTO charging_subscription.orders
        (id,account_id,product_id,vehicle_id,quantity,state,idempotency_key,request_hash,stripe_subscription_id)
        VALUES($1,$2,$3,$4,1,'paid','capacity-billing-order','capacity-fixture',$5)`,
      [order, tenant.id, product, vehicle, providerSubscription]);
      await client.query(`INSERT INTO charging_subscription.subscriptions
        (id,account_id,vehicle_id,order_id,contract,billing,starts_at,ends_at)
        VALUES($1,$2,$3,$4,'active','paid',to_timestamp($5),to_timestamp($6))`,
      [subscription, tenant.id, vehicle, order, starts, initialEnds]);
    });
    let providerPaid = true;
    let retrievals = 0;
    const stripe = {
      webhooks,
      subscriptions: { retrieve: async id => {
        assert.equal(id, providerSubscription);
        retrievals += 1;
        return { id, livemode: false, status: 'active', latest_invoice: providerInvoice, start_date: starts,
          items: { has_more: false, data: [{ id: 'si_CapacityFixture', price: { id: priceId },
            quantity: 1, current_period_start: starts, current_period_end: paidEnds }] } };
      } },
      invoices: {
        retrieve: async id => {
          assert.equal(id, providerInvoice);
          retrievals += 1;
          return { id, livemode: false, status: providerPaid ? 'paid' : 'open', amount_paid: providerPaid ? amountMinor : 0,
            amount_remaining: providerPaid ? 0 : amountMinor, currency: 'sek',
            parent: { subscription_details: { subscription: providerSubscription } } };
        },
        async *listLineItems(id) {
          assert.equal(id, providerInvoice);
          retrievals += 1;
          yield { livemode: false, amount: amountMinor, currency: 'sek', period: { start: starts, end: paidEnds },
            parent: { subscription_item_details: { subscription_item: 'si_CapacityFixture',
              subscription: providerSubscription, proration: false } } };
        },
      },
    };
    const webhookSecret = 'whsec_' + randomUUID();
    const billing = new Billing(db, { stripe, webhookSecret, ingressDb, publicOrigin: 'https://capacity.invalid' });
    const readState = () => db.transaction('worker', async client => (await client.query(`
      SELECT contract, billing, (extract(epoch from ends_at))::int AS ends
      FROM charging_subscription.subscriptions WHERE id=$1 AND account_id=$2
    `, [subscription, tenant.id])).rows[0]);
    return { billing, ingress, ingressPool, order, initialEnds, paidEnds, readState,
      setProviderPaid(value) { providerPaid = value; },
      retrievalCount() { return retrievals; },
      signature(payload) { return webhooks.generateTestHeaderString({ payload, secret: webhookSecret }); },
    };
  } catch (error) {
    await ingressPool.end();
    throw error;
  }
}

export async function measureEnduranceBilling({ origin, db, fixture, durationSeconds, intervalSeconds, signal, started }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/u);
  const timings = capacityTimings(true);
  const planned = Math.ceil(durationSeconds / intervalSeconds);
  let attempted = 0, completed = 0, missed = 0, accepted = 0, processed = 0;
  let failureStates = 0, paidStates = 0, replays = 0, denied = 0, failedStage = null;
  let ends = fixture.initialEnds;
  const event = (suffix, type, livemode = false) => JSON.stringify({
    id: eventPrefix + suffix, type, livemode, data: { object: { id: providerInvoice } },
  });
  const post = async (payload, signature = fixture.signature(payload)) => {
    const response = await fetch(origin + '/webhooks/stripe', { method: 'POST', body: payload,
      headers: { 'stripe-signature': signature }, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    return { status: response.status, body: await response.json() };
  };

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
    const operationStarted = performance.now();
    let stage = 'invalid_deliveries';
    try {
      if (denied === 0) {
        const invalid = await post(event('invalid', 'invoice.paid'), 'invalid');
        assert.deepEqual([invalid.status, invalid.body.error], [400, 'INVALID_SIGNATURE']);
        denied += 1;
        const live = await post(event('live', 'invoice.paid', true));
        assert.deepEqual([live.status, live.body.error], [400, 'WRONG_PAYMENT_ENVIRONMENT']);
        denied += 1;
      }
      let paidPayload;
      for (const paid of [false, true]) {
        fixture.setProviderPaid(paid);
        stage = paid ? 'paid_ingress' : 'failed_ingress';
        const payload = event(`${interval}_${paid ? 'paid' : 'failed'}`, paid ? 'invoice.paid' : 'invoice.payment_failed');
        const reply = await post(payload);
        assert.deepEqual([reply.status, reply.body.received], [200, true]);
        accepted += 1;
        stage = paid ? 'paid_worker' : 'failed_worker';
        assert.equal(await fixture.billing.processOne(), true);
        processed += 1;
        if (paid) ends = fixture.paidEnds;
        assert.deepEqual(await fixture.readState(), { contract: 'active', billing: paid ? 'paid' : 'past_due', ends });
        if (paid) {
          paidStates += 1;
          paidPayload = payload;
        } else failureStates += 1;
      }
      stage = 'duplicate';
      const duplicate = await post(paidPayload);
      assert.deepEqual([duplicate.status, duplicate.body.received], [200, true]);
      const retrievalsBefore = fixture.retrievalCount();
      assert.equal(await fixture.billing.processOne(), false);
      assert.equal(fixture.retrievalCount(), retrievalsBefore);
      assert.deepEqual(await fixture.readState(), { contract: 'active', billing: 'paid', ends });
      replays += 1;
      completed += 1;
      timings.add(performance.now() - operationStarted);
    } catch {
      failedStage = stage;
      break;
    }
  }
  const { rows: [inbox] } = await db.transaction('worker', client => client.query(`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE status='done' AND attempts=0)::int AS processed,
      count(*) FILTER (WHERE event_id = ANY($2::text[]))::int AS invalid
    FROM charging_subscription.inbox WHERE provider='stripe' AND left(event_id,length($1))=$1
  `, [eventPrefix, [eventPrefix + 'invalid', eventPrefix + 'live']]));
  const reconciled = inbox.total === accepted && inbox.processed === processed && inbox.invalid === 0;
  return {
    cadenceSeconds: intervalSeconds, planned, attempted, completed, missed, unreached: planned - attempted - missed,
    accepted, processed, failureStates, paidStates, replays, denied, failedStage, ingress: fixture.ingress,
    providerRetrievals: fixture.retrievalCount(), inbox, reconciled, p95Ms: timings.percentile(0.95),
    allBillingCompleted: !signal.aborted && completed === planned && denied === 2 && reconciled,
  };
}
