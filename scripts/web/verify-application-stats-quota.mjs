#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { statsAwsFixture } from "./support/application-stats-aws-fixture.mjs";

const image = "valkey/valkey@sha256:9971099af41c36e887aabdfe22b80c0fe45df949163dfc9cb434febc57cfc3fc";
const scratch = mkdtempSync(join(tmpdir(), "fx-stats-quota-"));
const certificate = join(scratch, "localhost.crt");
const key = join(scratch, "localhost.key");
const password = "disposable-application-stats-fixture";
const secret = "disposable-application-rpc-fixture";
const origins = [];
const children = [];
const failures = [];
const submits = [];
let container;
let statsCalls = 0;
const bridgeUser = "bridge-fixture";
let bridge;

const fixture = createServer(async (request, response) => {
 try {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (bridge && await bridge.serve(request, response, Buffer.concat(chunks))) return;
  assert.equal(request.url, "/functions/v1/flexexa-applications");
  assert.equal(request.method, "POST");
  const { action, data, secret: presentedSecret } = JSON.parse(Buffer.concat(chunks));
  assert.equal(presentedSecret, secret);
  if (action === "stats") {
   statsCalls++;
   await delay(120);
   response.end(JSON.stringify({ count: 116, remaining: 884 }));
  } else {
   assert.equal(action, "submit");
   submits.push(data);
   response.end(JSON.stringify({ limited: true }));
  }
 } catch (error) {
  failures.push(error);
  response.writeHead(500).end();
 }
});

function docker(...args) {
 return execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();
}

async function port() {
 const probe = createServer();
 await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
 const result = probe.address().port;
 await new Promise(resolve => probe.close(resolve));
 return result;
}

async function startNext(overrides = {}) {
 const bind = await port();
 const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(bind)], {
  env: {
   ...process.env,
   NODE_EXTRA_CA_CERTS: certificate,
   NEXT_TELEMETRY_DISABLED: "1",
   VERCEL: "1",
   FLEXEXA_SUPABASE_URL: `http://127.0.0.1:${fixture.address().port}`,
   FLEXEXA_SUPABASE_KEY: "disposable-anon-fixture",
   FLEXEXA_WAITLIST_SECRET: secret,
   FLEXEXA_APPLICATION_STATS_QUOTA: "true",
   FLEXEXA_APPLICATION_STATS_VALKEY_URL: `rediss://default:${password}@localhost:${valkeyPort}`,
   FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE: "fixture",
   FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT: "2",
   FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT: "8",
   ...overrides,
  },
  stdio: ["ignore", "ignore", "pipe"],
 });
 children.push(child);
 let errors = "";
 child.stderr.on("data", chunk => { errors = (errors + chunk.toString()).slice(-4096); });
 const origin = `http://127.0.0.1:${bind}`;
 for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt++) {
  const ready = await fetch(origin + "/robots.txt", { signal: AbortSignal.timeout(500) }).catch(() => null);
  if (ready?.ok) return origin;
  await delay(100);
 }
 throw new Error("Next fixture failed to start. " + errors);
}

async function getStats(origin, headers = {}) {
 const response = await fetch(origin + "/api/applications", { headers, signal: AbortSignal.timeout(5_000) });
 assert.equal(response.headers.get("cache-control"), "no-store");
 const body = await response.json();
 if (response.ok) assert.deepEqual(body, { count: 116, remaining: 884 });
 if (response.status === 429) assert.match(response.headers.get("retry-after") ?? "", /^(?:[1-9]|[1-5]\d|60)$/);
 if (response.status === 503) assert.match(body.requestId, /^[\da-f-]{36}$/);
 return response.status;
}

function valkey(...args) {
 return docker("exec", "-e", `REDISCLI_AUTH=${password}`, container, "valkey-cli",
  "--raw", "--tls", "--cacert", "/tmp/fixture/localhost.crt", ...args);
}

let valkeyPort;
try {
 execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", certificate], { stdio: "ignore" });
 container = docker("create", "--network", "bridge", "-p", "127.0.0.1::6379", "--entrypoint", "valkey-server",
  image, "--port", "0", "--tls-port", "6379", "--tls-auth-clients", "no", "--tls-cert-file", "/tmp/fixture/localhost.crt",
  "--tls-key-file", "/tmp/fixture/localhost.key", "--tls-ca-cert-file", "/tmp/fixture/localhost.crt",
  "--requirepass", password, "--save", "", "--appendonly", "no");
 docker("cp", scratch, container + ":/tmp/fixture");
 docker("start", container);
 valkeyPort = Number(docker("port", container, "6379/tcp").split(":").at(-1));
 assert.equal(valkey("PING"), "PONG");

 fixture.listen(0, "127.0.0.1");
 await once(fixture, "listening");
 if (process.argv.includes("--bridge")) {
  assert.equal(valkey("ACL", "SETUSER", bridgeUser, "on", ">" + password,
   "~flexexa:{application-stats:fixture}:*", "-@all", "+eval", "+get", "+set", "+time"), "OK");
  assert.match(valkey("--user", bridgeUser, "GET", "flexexa:{unrelated}:global"), /NOPERM/);
  setDefaultCACertificates([...getCACertificates("default"), readFileSync(certificate, "utf8")]);
  bridge = await statsAwsFixture(scratch, {namespace:"fixture",clientLimit:2,globalLimit:8}, () => ({
   host:"localhost", port:valkeyPort, username:bridgeUser, password,
  }));
 }
 const bridgeEnv = bridge ? {...bridge.env, STATS_TEST_AWS_PORT:String(fixture.address().port)} : {};
 origins.push(...await Promise.all([startNext(), startNext(bridgeEnv)]));
 assert.equal(new Set(children.map(child => child.pid)).size, 2);

 // Run contention away from the edge of a fixed server-side minute.
 const seconds = Number(valkey("TIME").split("\n")[0]) % 60;
 if (seconds > 50) await delay((61 - seconds) * 1_000);
 const requests = (count, headerAt) => Promise.all(Array.from({length: count}, (_, index) =>
  getStats(origins[index % 2], headerAt(index))));
 const accepted = statuses => statuses.filter(status => status === 200).length;
 const assertQuota = (statuses, expected) => {
  if (failures.length) throw failures[0];
  assert.equal(accepted(statuses), expected);
  assert.ok(statuses.every(status => status === 200 || status === 429), statuses.join(",") + (bridge ? " AWS fixture "+JSON.stringify(bridge.counts()) : ""));
 };

 assertQuota(await requests(12, () => ({ "x-vercel-forwarded-for": "192.0.2.1" })), 2);
 assertQuota(await requests(8, index => ({
  "x-forwarded-for": `198.51.100.${index + 1}`,
  ...(index % 2 && { "x-vercel-forwarded-for": "192.0.2.2, 192.0.2.3" }),
 })), 2);
 assertQuota(await requests(24, index => ({ "x-vercel-forwarded-for": `203.0.113.${index + 1}` })), 4);
 assert.ok(statsCalls >= 1 && statsCalls <= 2, `unexpected statistics RPC count: ${statsCalls}`);

 const prefix = "flexexa:{application-stats:fixture}";
 assert.equal(valkey("GET", `${prefix}:global`), "8");
 const clientKeys = valkey("KEYS", `${prefix}:client:*`).split("\n");
 assert.equal(clientKeys.length, 6, "denials must not allocate client keys");
 assert.ok(clientKeys.every(name => /:client:[0-9a-f]{64}$/.test(name)));
 const ttl = Number(valkey("PTTL", `${prefix}:global`));
 assert.ok(ttl > 0 && ttl <= 60_000);
 assert.ok(clientKeys.every(name => Number(valkey("PEXPIRETIME", name)) === Number(valkey("PEXPIRETIME", `${prefix}:global`))));
 const callsBeforeDenials = statsCalls;
 assertQuota(await requests(12, index => ({ "x-vercel-forwarded-for": `198.51.100.${index + 1}` })), 0);
 assert.equal(statsCalls, callsBeforeDenials, "quota denials did not reach statistics RPC");

 const submit = await fetch(origins[0] + "/api/applications", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: origins[0].replace("127.0.0.1", "localhost"), "x-vercel-forwarded-for": "192.0.2.1" },
  body: JSON.stringify({ email: "fixture@example.invalid", first_name: "Teknik", last_name: "Prov",
   car: "Testbil", annual_miles: 1500, privacy_ack: true, privacy_version: "applications-2026-11-02-v1" }),
 });
 assert.equal(submit.status, 429, await submit.text());
 assert.equal(submits.length, 1);
 assert.equal(submits[0].network_hash, createHmac("sha256", secret).update("applications-network:192.0.2.1").digest("hex"));
 assert.equal(valkey("GET", `${prefix}:global`), "8");

 const callsBeforeUntrusted = statsCalls;
 const untrusted = await startNext({ NODE_EXTRA_CA_CERTS: "" });
 assert.equal(await getStats(untrusted), 503);
 assert.equal(statsCalls, callsBeforeUntrusted);

 if (bridge) {
  const before = bridge.counts();
  assert.ok(before.assumeCount >= 1 && before.assumeCount < before.invokeCount);
  assert.equal(await getStats(origins[1], {"x-vercel-forwarded-for":"192.0.2.6"}), 429);
  assert.equal(bridge.counts().invokeCount, before.invokeCount + 1);
  assert.equal(valkey("ACL", "SETUSER", bridgeUser, "resetkeys", "~flexexa:{application-stats:uncertain}:*"), "OK");
  bridge.dropNextResponse();
  const beforeLost = bridge.counts().invokeCount;
  const oldStatsCalls = statsCalls;
  assert.equal(await getStats(origins[1], {"x-vercel-forwarded-for":"192.0.2.7"}), 503);
  assert.equal(bridge.counts().invokeCount, beforeLost + 1, "ambiguous Lambda invoke was not replayed");
  assert.equal(valkey("GET", "flexexa:{application-stats:uncertain}:global"), "1");
  assert.equal(statsCalls, oldStatsCalls);
 }

 const callsBeforeOutage = statsCalls;
 docker("stop", "--time", "0", container);
 assert.equal(await getStats(origins[0]), 503);
 assert.equal(await getStats(origins[1]), 503);
 assert.equal(statsCalls, callsBeforeOutage);
 const [disabled, misconfigured] = await Promise.all([
  startNext({ FLEXEXA_APPLICATION_STATS_QUOTA: "false" }),
  startNext({ FLEXEXA_APPLICATION_STATS_VALKEY_URL: "redis://localhost:6379" }),
 ]);
 assert.equal(await getStats(disabled), 200);
 assert.equal(await getStats(misconfigured), 503);
 assert.equal(failures.length, 0);
 console.log(`Shared Valkey quota passed across two Next processes (${bridge ? "direct + signed bridge" : "direct"}). 8/56 admitted, all 48 denials no-store with Retry-After, ${callsBeforeOutage} statistics RPC calls. POST, off, invalid config, untrusted TLS and outage passed.`);
} finally {
 await Promise.all(children.map(async child => {
  if (child.exitCode !== null) return;
  const exit = once(child, "exit");
  child.kill();
  await exit;
 }));
 fixture.closeAllConnections();
 fixture.close();
 try {
  if (container) docker("rm", "--force", container);
 } finally {
  rmSync(scratch, { recursive: true, force: true });
 }
}
