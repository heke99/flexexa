import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const account = '12345678-1234-4123-8123-123456781234';
const authorization = 'Bearer private.fixture.credential';
const publishableKey = 'sb_publishable_customer_contract_fixture';
const marker = 'private fixture upstream payload';
const prefix = '/api/kundkonto';
const orders = `${prefix}/${account}/bestallningar`;
const products = `${prefix}/${account}/produkter`;
const vehicles = `${prefix}/${account}/fordon?after=YQ`;
const tmp = await mkdtemp(join(tmpdir(), 'flexexa-customer-contract-'));
const certificate = join(tmp, 'cert.pem');
const key = join(tmp, 'key.pem');
const nextBin = resolve('node_modules/next/dist/bin/next');
const processes = [];
const calls = [];
const authCalls = [];
const requests = new Set();
let fixture;
let authReply;
let authFixture;

async function start(flag, overrides = {}) {
  const listener = createSocket().listen(0, host);
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  const upstream = `https://${host}:${fixture.address().port}`;
  const child = spawn(process.execPath, [nextBin, 'start', '--hostname', host, '--port', String(port)], {
    env: { ...process.env, NODE_ENV: 'production', NODE_EXTRA_CA_CERTS: certificate,
      FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW: flag, FLEXEXA_CUSTOMER_EMAIL_OTP_PREVIEW: 'false',
      FLEXEXA_CUSTOMER_AUTH_URL: `https://${host}:${authFixture.address().port}`, FLEXEXA_CUSTOMER_API_URL: upstream,
      FLEXEXA_CUSTOMER_AUTH_PUBLISHABLE_KEY: publishableKey, ...overrides },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const stopped = once(child, 'exit');
  processes.push({ child, stopped });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const base = `http://${host}:${port}`;
  for (let wait = 0; wait < 100; wait++) {
    assert.equal(child.exitCode, null, stderr);
    const ready = await fetch(base, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (ready?.ok) {
      await ready.body.cancel();
      return { base, logs: () => stderr };
    }
    await delay(100);
  }
  throw new Error(`Next did not become ready: ${stderr}`);
}

async function probe(next, path, status, body, technicalClass = null, retryAfter = null, { method = 'GET', bearer = authorization } = {}) {
  const response = await fetch(next.base + path, {
    method,
    headers: { ...(bearer && { Authorization: bearer }), 'X-Request-ID': marker, Origin: next.base },
    signal: AbortSignal.timeout(14000),
  });
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-flexexa-error-class'), technicalClass);
  assert.equal(response.headers.get('retry-after'), retryAfter);
  const requestId = response.headers.get('x-request-id');
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.ok(!requests.has(requestId));
  requests.add(requestId);
  assert.deepEqual(await response.json(), body);
  return requestId;
}

try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${host}`,
    '-addext', `subjectAltName=IP:${host}`, '-keyout', key, '-out', certificate], { stdio: 'ignore' });
  const reply = { status: 200, body: { items: [] } };
  const tls = { cert: await readFile(certificate), key: await readFile(key) };
  authFixture = createHttpsServer(tls, (request, response) => {
    assert.equal(request.url, '/auth/v1/user');
    assert.equal(request.headers.authorization, authorization);
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.apikey, publishableKey);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.origin, undefined);
    authCalls.push(request.url);
    assert.ok(authReply);
    response.writeHead(authReply.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(authReply.body));
  }).listen(0, host);
  fixture = createHttpsServer(tls, (request, response) => {
    assert.equal(request.headers.authorization, authorization);
    assert.equal(request.headers.apikey, undefined);
    calls.push(request.url);
    if (reply.stall) return;
    response.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
    response.end(reply.raw ?? JSON.stringify(reply.body));
  }).listen(0, host);
  await Promise.all([once(fixture, 'listening'), once(authFixture, 'listening')]);
  const next = await start('true');
  const invalid = await start('TRUE');
  const expected = [];
  const technical = async (target, path, status, name, route) => {
    const requestId = await probe(target, path, status, { error: 'UNAVAILABLE' }, name);
    expected.push({ requestId, name, route, status: reply.status });
  };

  await technical(invalid, prefix, 404, 'CONFIGURATION_INVALID', 'accounts');
  assert.equal(calls.length, 0);
  Object.assign(reply, { status: 403, body: { error: 'MFA_REQUIRED', secret: marker } });
  await probe(next, prefix, 403, { error: 'MFA_REQUIRED' });
  reply.body = { error: marker };
  await probe(next, prefix, 403, { error: 'ACCESS_DENIED' });
  reply.status = 401;
  await probe(next, prefix, 401, { error: 'UNAUTHENTICATED' });
  Object.assign(reply, { status: 429, headers: { 'Retry-After': '7' } });
  await probe(next, prefix, 429, { error: 'RATE_LIMITED' }, null, '7');
  Object.assign(reply, { status: 400, body: { error: 'INVALID_CURSOR' }, headers: {} });
  await probe(next, vehicles, 400, { error: 'INVALID_CURSOR' });
  assert.equal(calls.at(-1), `/v1/accounts/${account}/vehicles?limit=25&after=YQ`);
  const count = calls.length;
  await probe(next, prefix + '/00000000-0000-0000-0000-000000000000/produkter', 400, { error: 'INVALID_INPUT' });
  assert.equal(calls.length, count);

  Object.assign(reply, { status: 422, body: { error: marker } });
  await technical(next, prefix, 503, 'COMMERCE_REJECTED', 'accounts');
  reply.status = 502;
  await technical(next, prefix, 503, 'COMMERCE_UNAVAILABLE', 'accounts');
  Object.assign(reply, { status: 200, raw: marker });
  await technical(next, prefix, 503, 'COMMERCE_INVALID_RESPONSE', 'accounts');
  delete reply.raw;
  reply.body = { items: [{ id: account, state: 'pending', created_at: '2026-11-26T10:00:00Z',
    agreement: { amount_minor: marker, currency: 'SEK' } }] };
  await technical(next, orders, 503, 'COMMERCE_INVALID_RESPONSE', 'orders');
  reply.body = { items: [{ product_key: marker }], requests: [] };
  await technical(next, products, 503, 'COMMERCE_INVALID_RESPONSE', 'products');
  reply.body = { items: [], requests: [] };
  await probe(next, products, 200, reply.body);
  const vehicleItems = Array.from({ length: 25 }, (_, index) => ({
    id: `12345678-1234-4123-8123-${String(index + 1).padStart(12, '0')}`,
    country: 'SE', plate: `FLT${index + 100}`, verified_at: null,
  }));
  reply.body = { items: vehicleItems, nextCursor: 'YQ' };
  await technical(next, vehicles, 503, 'COMMERCE_INVALID_RESPONSE', 'vehicles');
  reply.body = { items: vehicleItems, nextCursor: 'Yg' };
  await probe(next, vehicles, 200, reply.body);
  reply.body = { items: [vehicleItems[0]], nextCursor: null };
  await probe(next, vehicles, 200, reply.body);
  await probe(next, vehicles.split('?')[0], 200, reply.body);
  Object.assign(reply, { status: 302, headers: { Location: `https://${host}:${fixture.address().port}/unexpected` } });
  await technical(next, prefix, 503, 'COMMERCE_TRANSPORT', 'accounts');
  assert.ok(!calls.includes('/unexpected'));
  reply.stall = true;
  await technical(next, prefix, 503, 'COMMERCE_TIMEOUT', 'accounts');

  const otherAccount = '25871c35-66f9-41b8-9691-cffcdf39e2a5';
  const firstUser = 'cbba8cd9-d3ef-4e8d-a5af-6ecb87d9f9b9';
  const secondUser = 'f4181cf7-4a2a-47c6-85ee-35a29b18da53';
  const mapping = JSON.stringify({ [firstUser]: account, [secondUser]: otherAccount });
  const pilot = await start('false', { VERCEL_ENV: 'production', FLEXEXA_CUSTOMER_PILOT_ENABLED: 'true',
    FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: mapping });
  const scopedPreview = await start('false', { VERCEL_ENV: 'preview', FLEXEXA_CUSTOMER_PILOT_ENABLED: 'true',
    FLEXEXA_CUSTOMER_PILOT_ACCOUNTS: mapping });
  const entries = [
    { id: account, name: 'First fixture', kind: 'personal', role: 'owner' },
    { id: otherAccount, name: 'Second fixture', kind: 'business', role: 'billing' },
  ];
  Object.assign(reply, { status: 200, body: { items: entries }, stall: false, headers: {} });
  const verified = { id: firstUser.toUpperCase(), email: 'pilot.fixture@example.invalid',
    email_confirmed_at: '2026-11-26T10:00:00Z' };
  const callsBeforePilot = calls.length;
  const authBeforePilot = authCalls.length;
  assert.equal(authBeforePilot, 0, 'Unscoped preview behavior must not perform an extra Auth verification');
  await probe(pilot, prefix, 401, { error: 'UNAUTHENTICATED' }, null, null, { bearer: null });
  for (const path of [prefix, products + '/charging_subscription', `${prefix}/${account}/integritet/utdrag`,
    `${prefix}/${account}/integritet/begaran`]) {
    await probe(pilot, path, 403, { error: 'ACCESS_DENIED' }, null, null, { method: 'POST' });
  }
  await probe(pilot, prefix + '/sakerhet/logga-ut-alla', 404, { error: 'UNAVAILABLE' }, null, null, { method: 'POST' });
  assert.equal(authCalls.length, authBeforePilot);
  authReply = { status: 401, body: { error: marker } };
  await probe(pilot, prefix, 401, { error: 'UNAUTHENTICATED' });
  authReply = { status: 200, body: { ...verified, id: '597afc08-2494-41bc-af4d-e834a3907905' } };
  await probe(pilot, prefix, 403, { error: 'ACCESS_DENIED' });
  authReply.body = { ...verified, email_confirmed_at: null };
  await probe(pilot, prefix, 403, { error: 'VERIFIED_EMAIL_REQUIRED' });
  authReply.body = { email: verified.email };
  await technical(pilot, prefix, 503, 'AUTH_INVALID_RESPONSE', 'accounts');
  authReply.body = verified;
  await probe(pilot, `${prefix}/${otherAccount}/fordon`, 403, { error: 'ACCESS_DENIED' });
  assert.equal(calls.length, callsBeforePilot, 'Denied pilot requests must not reach Commerce');
  await probe(pilot, prefix, 200, { items: [entries[0]] });
  authReply.body = { ...verified, id: secondUser };
  await probe(scopedPreview, prefix, 200, { items: [entries[1]] });
  await probe(scopedPreview, prefix, 403, { error: 'ACCESS_DENIED' }, null, null, { method: 'POST' });
  authReply.body = verified;
  reply.body = { items: [], requests: [] };
  await probe(pilot, products, 200, reply.body);
  assert.deepEqual(calls.slice(callsBeforePilot), ['/v1/accounts', '/v1/accounts', `/v1/accounts/${account}/product-access`]);

  const logs = next.logs() + invalid.logs() + pilot.logs() + scopedPreview.logs();
  assert.ok([account, authorization, marker].every(secret => !logs.includes(secret)));
  const fields = logs.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.equal(fields.length, expected.length);
  for (const { requestId, route, name, status } of expected) {
    const record = fields.find(entry => entry.requestId === requestId);
    const withUpstreamStatus = ['COMMERCE_REJECTED', 'COMMERCE_UNAVAILABLE', 'COMMERCE_INVALID_RESPONSE', 'AUTH_INVALID_RESPONSE'].includes(name);
    assert.deepEqual(record, { event: 'customer_api_failure', requestId, route, technicalClass: name,
      ...(withUpstreamStatus ? { upstreamStatus: status } : {}),
      ...(name === 'CONFIGURATION_INVALID' ? { fields: ['FLEXEXA_CUSTOMER_ACCOUNT_PREVIEW'] } : {}) });
  }
  console.log('Customer API verified against local production Next and loopback HTTPS');
} finally {
  for (const { child } of processes) child.kill();
  await Promise.all(processes.map(({ stopped }) => stopped));
  for (const server of [fixture, authFixture]) {
    if (!server) continue;
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
  await rm(tmp, { recursive: true, force: true });
}
