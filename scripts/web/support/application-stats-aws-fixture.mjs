import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hash } from "@smithy/hash-node";
import { SignatureV4 } from "@smithy/signature-v4";
import { createBridgeHandler, iamValkeyOptions } from "../../../infra/aws/application-stats-quota/handler.mjs";

const region = "eu-north-1";
const account = "123456789012";
const functionArn = `arn:aws:lambda:${region}:${account}:function:flexexa-dev-application-stats-quota:live`;
const roleArn = `arn:aws:iam::${account}:role/flexexa-dev-application-stats-quota-invoke`;
const credentials = {accessKeyId: "ASIAFIXTUREONLY", secretAccessKey: "stat-quota-test-only-aws-secret", sessionToken: "stat-quota-session-fixture"};
const token = [
 Buffer.from(JSON.stringify({alg:"RS256"})).toString("base64url"),
 Buffer.from(JSON.stringify({
  iss: "https://oidc.vercel.com/div3rsa", aud: "https://vercel.com/div3rsa",
  sub: "owner:div3rsa:project:flexexa:environment:preview",
  exp: Math.floor(Date.now() / 1_000) + 900,
 })).toString("base64url"),
 "fixture",
].join(".");
const signer = new SignatureV4({credentials, region, service: "lambda", sha256: Hash.bind(null, "sha256")});

export async function statsAwsFixture(scratch, limits, connect) {
 // Test-only routing intercepts the signed HTTPS targets after SDK signing.
 const preload = join(scratch, "aws-loopback.cjs");
 writeFileSync(preload, `
const https = require("node:https");
const http = require("node:http");
const realRequest = https.request;
https.request = (input, ...args) => {
 const host = input.hostname ?? input.host;
 if (!["lambda.eu-north-1.amazonaws.com", "sts.eu-north-1.amazonaws.com"].includes(host)) {
  return realRequest(input, ...args);
 }
 return http.request({
  ...input, hostname: "127.0.0.1", port: process.env.STATS_TEST_AWS_PORT,
  protocol: "http:", agent: false, headers: {...input.headers, "x-fixture-target": host},
 }, ...args);
};
`);
 const handler = createBridgeHandler(limits, connect);
 const uncertain = createBridgeHandler({...limits, namespace:"uncertain"}, connect);
 let dropResponse = false;
 let invokeCount = 0;
 let assumeCount = 0;
 const connectToken = await iamValkeyOptions({
  AWS_REGION: region, AWS_ACCESS_KEY_ID: credentials.accessKeyId, AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
  AWS_SESSION_TOKEN: credentials.sessionToken,
  FLEXEXA_APPLICATION_STATS_CACHE_NAME: "flexexa-dev-application-stats-quota",
  FLEXEXA_APPLICATION_STATS_CACHE_USER: "flexexa-dev-application-stats-quota",
  FLEXEXA_APPLICATION_STATS_CACHE_HOST: "primary.example.eun1.cache.amazonaws.com",
 });
 const parsed = new URL("https://" + connectToken.password);
 assert.equal(parsed.host, "flexexa-dev-application-stats-quota");
 assert.equal(parsed.searchParams.get("Action"), "connect");
 assert.equal(parsed.searchParams.get("User"), connectToken.username);
 assert.equal(parsed.searchParams.get("X-Amz-Expires"), "900");
 assert.equal(parsed.searchParams.get("X-Amz-Security-Token"), credentials.sessionToken);
 assert.match(parsed.searchParams.get("X-Amz-Credential"), /\/eu-north-1\/elasticache\/aws4_request$/);
 assert.match(parsed.searchParams.get("X-Amz-Signature"), /^[0-9a-f]{64}$/);

 return {
  env: {
   FLEXEXA_APPLICATION_STATS_QUOTA_MODE: "lambda",
   FLEXEXA_APPLICATION_STATS_LAMBDA_ARN: functionArn,
   FLEXEXA_APPLICATION_STATS_LAMBDA_ROLE_ARN: roleArn,
   // Verify Lambda owns the limits and the web process needs no Valkey config.
   FLEXEXA_APPLICATION_STATS_VALKEY_URL: "",
   FLEXEXA_APPLICATION_STATS_QUOTA_NAMESPACE: "",
   FLEXEXA_APPLICATION_STATS_CLIENT_LIMIT: "",
   FLEXEXA_APPLICATION_STATS_GLOBAL_LIMIT: "",
   VERCEL_ENV: "preview",
   VERCEL_OIDC_TOKEN: token,
   NODE_OPTIONS: `--require=${preload}`,
  },
  dropNextResponse() {dropResponse = true;},
  counts() {return {invokeCount, assumeCount};},
  async serve(request, response, body) {
   const target = request.headers["x-fixture-target"];
   if (target === `sts.${region}.amazonaws.com`) {
    assumeCount++;
    assert.equal(request.method, "POST");
    const query = new URLSearchParams(body.toString());
    assert.equal(query.get("Action"), "AssumeRoleWithWebIdentity");
    assert.equal(query.get("RoleArn"), roleArn);
    assert.equal(query.get("WebIdentityToken"), token);
    const expiration = new Date(Date.now()+900_000).toISOString();
    response.writeHead(200, {"Content-Type":"text/xml"}).end(`<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>${credentials.accessKeyId}</AccessKeyId><SecretAccessKey>${credentials.secretAccessKey}</SecretAccessKey><SessionToken>${credentials.sessionToken}</SessionToken><Expiration>${expiration}</Expiration></Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`);
    return true;
   }
   if (target !== `lambda.${region}.amazonaws.com`) return false;
   invokeCount++;
   assert.equal(request.method, "POST");
   assert.equal(decodeURIComponent(request.url), `/2015-03-31/functions/${functionArn}/invocations`);
   assert.equal(request.headers["x-amz-invocation-type"], "RequestResponse");
   const {authorization} = request.headers;
   const names = /SignedHeaders=([^,]+),/.exec(authorization)?.[1].split(";");
   assert.ok(names?.includes("host"));
   const signedHeaders = Object.fromEntries(names.map(name => [name,request.headers[name]]));
   const date = request.headers["x-amz-date"].replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z");
   const check = await signer.sign({
    method: request.method, protocol:"https:", hostname:target, path:request.url, body,
    headers:signedHeaders,
   }, {signingDate:new Date(date)});
   assert.equal(authorization, check.headers.authorization);
   const event = JSON.parse(body.toString());
   assert.deepEqual(Object.keys(event),["identity"]);
   assert.match(event.identity, /^[0-9a-f]{64}$/);
   if (dropResponse) {
    dropResponse = false;
    await uncertain(event);
    response.destroy(); // Budget may have committed when the caller times out.
    return true;
   }
   try {
    const result = await handler(event);
    response.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify(result));
   } catch {
    response.writeHead(200, {"Content-Type":"application/json", "x-amz-function-error":"Unhandled"}).end('{"errorMessage":"fixture"}');
   }
   return true;
  },
 };
}
