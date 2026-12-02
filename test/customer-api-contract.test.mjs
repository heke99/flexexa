import assert from 'node:assert/strict';
import test from 'node:test';
import { isCustomerResourceId } from '../src/lib/customer-accounts.ts';
import { normalizeCustomerOrders } from '../src/lib/customer-orders.ts';
import { normalizeProductAccess, productAccessPath } from '../src/lib/customer-product-access.ts';
import { customerSandboxGlobalLogoutEnabled, inspectCustomerPreview } from '../src/lib/customer-preview-settings.ts';

const id = 'febdb492-ed0c-4f9d-9ce9-4dbc16c1230c';
const date = '2026-11-22T12:30:00.000Z';
const validPrice = { amount_minor: 12345, currency: 'sEk' };
const order = { id, created_at: date, quantity: 1 };

test('production requires a valid account mapping and previews may opt into the same scope', () => {
  const config = {
    FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'true', FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT: 'true',
    FLEXEXA_CUSTOMER_AUTH_URL: 'https://auth.example.invalid',
    FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    FLEXEXA_CUSTOMER_API_URL: 'https://rez0lwot3e.execute-api.eu-north-1.amazonaws.com',
  };
  const pilot = { ...config, FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'false', FLEXEXA_CUSTOMER_PILOT_ENABLED: 'true' };
  const production = { ...pilot, VERCEL_ENV: 'production' };
  assert.equal(inspectCustomerPreview({ VERCEL_ENV: 'production' }).state, 'disabled');
  assert.equal(inspectCustomerPreview(production).state, 'invalid');
  assert.equal(inspectCustomerPreview({ ...config, VERCEL_ENV: 'preview' }).config.pilotAccounts, null);
  for (const raw of ['', 'bad', '{}', '[]', JSON.stringify({ [id]: 'unknown' }),
    JSON.stringify({ [id]: id, [id.toUpperCase()]: id })]) {
    assert.equal(inspectCustomerPreview({ ...production, FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: raw }).state, 'invalid');
  }
  const account = '59f56920-ff24-4e66-b29a-0365f5a46f38';
  const raw = JSON.stringify({ [id.toUpperCase()]: account.toUpperCase() });
  assert.deepEqual(inspectCustomerPreview({ ...config, VERCEL_ENV: 'production', FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: raw }), {
    state: 'invalid', issues: ['FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW'],
  });
  assert.equal(inspectCustomerPreview({ ...production, FLEXEXA_CUSTOMER_PILOT_ENABLED: 'false',
    FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: raw }).state, 'disabled');
  assert.equal(inspectCustomerPreview({ ...production, FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW: 'true',
    FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: raw }).state, 'invalid');
  for (const environment of ['production', 'preview']) {
    const env = { ...pilot, VERCEL_ENV: environment, FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: raw };
    const result = inspectCustomerPreview(env);
    assert.equal(result.state, 'enabled');
    assert.deepEqual([...result.config.pilotAccounts], [[id, account]]);
    assert.equal(customerSandboxGlobalLogoutEnabled(env), false);
  }
});

test('global logout is locked to the exact Commerce sandbox in a configured preview', () => {
  const enabled = {
    VERCEL_ENV: 'preview', FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'true', FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT: 'true',
    FLEXEXA_CUSTOMER_AUTH_URL: 'https://auth.example.invalid', FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: 'sb_publishable_fixture',
    FLEXEXA_CUSTOMER_API_URL: 'https://rez0lwot3e.execute-api.eu-north-1.amazonaws.com',
  };
  assert.equal(customerSandboxGlobalLogoutEnabled(enabled), true);
  for (const invalid of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: undefined },
    { FLEXEXA_CUSTOMER_SANDBOX_GLOBAL_LOGOUT: 'false' }, { FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'false' },
    { FLEXEXA_CUSTOMER_API_URL: 'https://other.example.invalid' }, { FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: 'invalid' }]) {
    assert.equal(customerSandboxGlobalLogoutEnabled({ ...enabled, ...invalid }), false);
  }
});

test('customer resource IDs reject UUID sentinels and preserve real versions and case', () => {
  for (const value of [id, id.toUpperCase(), '01926571-0aba-7240-990a-e2b7e2ea958f']) {
    assert.equal(isCustomerResourceId(value), true);
    assert.ok(productAccessPath(value));
  }
  for (const value of ['00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff', '../accounts']) {
    assert.equal(isCustomerResourceId(value), false);
    assert.equal(productAccessPath(value), null);
  }
});

test('only sealed paid or refunded single-item orders may expose amount, with legacy rows supported', () => {
  const read = (state, agreement, quantity = 1) => normalizeCustomerOrders({ items: [{ ...order, state, agreement, quantity }] });
  for (const state of ['pending', 'blocked', 'paid', 'refunded']) {
    for (const legacy of [null, undefined]) {
      assert.deepEqual(read(state, legacy), { items: [{ id, state, createdAt: date, amountMinor: null, currency: null }] });
    }
    const showPrice = state === 'paid' || state === 'refunded';
    assert.deepEqual(read(state, validPrice), { items: [{ id, state, createdAt: date,
      amountMinor: showPrice ? 12345 : null, currency: showPrice ? 'SEK' : null }] });
    assert.equal(read(state, validPrice, 2).items[0].amountMinor, null);
    for (const invalid of [false, [], {}, { ...validPrice, amount_minor: 0 }, { ...validPrice, amount_minor: '1' },
      { ...validPrice, amount_minor: -1 }, { ...validPrice, amount_minor: 1.5 },
      { ...validPrice, amount_minor: Number.MAX_SAFE_INTEGER + 1 }, { ...validPrice, currency: 'USD' }]) {
      assert.equal(read(state, invalid), null);
    }
  }
  assert.equal(normalizeCustomerOrders({ items: [{ ...order, state: 'paid' }, { ...order, id: id.toUpperCase(), state: 'blocked' }] }), null);
});

test('one invalid product row rejects the entire authoritative access response', () => {
  const grant = { product_key: 'charging_subscription', status: 'active', version: 2, expires_at: null, enabled: true };
  const secondary = { ...grant, product_key: 'external_api' };
  const now = Date.parse(date);
  for (const invalid of [{ ...secondary, status: 'revoked' }, { ...secondary, expires_at: date }, { ...secondary, version: '2' },
    { ...secondary, enabled: 'true' }, { ...secondary, product_key: 'unknown' }, grant]) {
    assert.equal(normalizeProductAccess({ items: [grant, invalid], requests: [] }, now), null);
  }
  assert.deepEqual(normalizeProductAccess({ items: [{ ...grant, privateField: true }, secondary], requests: [] }, now), {
    items: [grant, secondary], requests: [],
  });
});

test('account preview is consistently disabled, enabled or invalid without leaking configured values', () => {
  const config = { FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'true', FLEXEXA_CUSTOMER_AUTH_URL: 'https://auth.example.test/',
    FLEXEXA_CUSTOMER_API_URL: 'https://api.example.test', FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: 'sb_publishable_fixture' };
  assert.deepEqual(inspectCustomerPreview({}), { state: 'disabled' });
  assert.deepEqual(inspectCustomerPreview({ ...config, FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'false' }), { state: 'disabled' });
  assert.deepEqual(inspectCustomerPreview({ ...config, FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW: 'true' }), {
    state: 'enabled', config: { authUrl: 'https://auth.example.test', apiUrl: 'https://api.example.test',
      publishableKey: 'sb_publishable_fixture', emailOtpEnabled: true, pilotAccounts: null },
  });
  assert.deepEqual(inspectCustomerPreview({ FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: 'True' }), {
    state: 'invalid', issues: ['FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW'],
  });
  assert.deepEqual(inspectCustomerPreview({ FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW: 'true' }), {
    state: 'invalid', issues: ['FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW'],
  });
  const invalid = inspectCustomerPreview({ ...config, FLEXEXA_CUSTOMER_API_URL: 'https://wrong.invalid/path',
    FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: 'not-a-client-key' });
  assert.deepEqual(invalid, { state: 'invalid', issues: ['FLEXEXA_CUSTOMER_API_URL', 'FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY'] });
});
