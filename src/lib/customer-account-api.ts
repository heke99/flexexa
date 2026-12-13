import "server-only";

import { randomUUID } from "node:crypto";
import { customerSandboxGlobalLogoutEnabled, inspectCustomerPreview } from "@/lib/customer-preview-settings";
import { isCustomerResourceId } from "@/lib/customer-accounts";
import type { RequestedProductKey } from "@/lib/customer-product-access";
import { JsonRequestError, readBoundedJson } from "@/lib/bounded-json-request";
import { customerAccountExportFilename, isPrivacyRequestKind, personalProfileExport, privacyReceipt, privacyStatusList, type PrivacyRequestKind } from "@/lib/customer-privacy";
import type { CustomerVehicleListPath } from "@/lib/customer-vehicles";
import type { CustomerSessionListPath } from "@/lib/customer-sessions";

const authErrors = ["MFA_REQUIRED", "RECOVERY_REQUIRED", "VERIFIED_EMAIL_REQUIRED"];
type AccountApiPath = "/v1/accounts" | "/v1/security/revoke-all" | `/v1/accounts/${string}/product-access` |
  `/v1/accounts/${string}/orders?limit=10` | CustomerVehicleListPath |
  CustomerSessionListPath | `/v1/accounts/${string}/sessions/${string}` |
  `/v1/accounts/${string}/${"privacy-requests" | "personal-data-export"}`;
type AccountWrite = {
  status: 200 | 201 | 202;
  body: () => object | Response | Promise<object | Response>;
  idempotencyKey?: string;
  conflict?: string;
  reauthentication?: boolean;
};
type TechnicalClass = "CONFIGURATION_INVALID" | "COMMERCE_TIMEOUT" | "COMMERCE_INVALID_RESPONSE" |
  "COMMERCE_REJECTED" | "COMMERCE_UNAVAILABLE" | "COMMERCE_TRANSPORT" |
  "AUTH_TIMEOUT" | "AUTH_INVALID_RESPONSE" | "AUTH_UNAVAILABLE" | "AUTH_TRANSPORT";
type NormalizeAccountPayload = (payload: unknown, pilotAccount?: string) => object | null;

function respond(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function isSameOrigin(request: Request) {
  const authority = request.headers.get("host");
  const scheme = new URL(request.url).protocol;
  return !!authority && request.headers.get("origin") === `${scheme}//${authority}`;
}

function customerRouteType(request: Request) {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/api/kundkonto/sakerhet/logga-ut-alla") return "revoke-all";
  const [, , , , resource, detail] = pathname.split("/");
  switch (resource) {
    case "produkter": return detail ? "product-request" : "products";
    case "bestallningar": return "orders";
    case "integritet": return detail === "utdrag" ? "personal-data-export" : "privacy-request";
    case "fordon": return "vehicles";
    case "laddningar": return detail ? "session-detail" : "sessions";
    default: return request.method === "POST" ? "account-create" : "accounts";
  }
}

export async function readCustomerAccountApi(
  request: Request,
  path: AccountApiPath | null,
  normalize: (payload: unknown) => object | null,
) {
  return customerAccountApi(request, path, payload => normalize(payload));
}

export async function readCustomerAccountList(request: Request, normalize: NormalizeAccountPayload) {
  return customerAccountApi(request, "/v1/accounts", normalize);
}

export async function requestCustomerProduct(request: Request, path: AccountApiPath | null, productKey: RequestedProductKey | null) {
  return customerAccountApi(request, productKey ? path : null, (payload) => {
    if (!payload || typeof payload !== "object" || !("requested" in payload) || !("productKey" in payload) ||
      payload.requested !== true || payload.productKey !== productKey) return null;
    return { requested: true, productKey };
  }, productKey ? { status: 202, body: () => ({ productKey }) } : undefined);
}

export function revokeCustomerSandboxSessions(request: Request) {
  return customerAccountApi(request, "/v1/security/revoke-all", payload => {
    if (!payload || typeof payload !== "object" || !("revoked" in payload) || payload.revoked !== true) return null;
    return { revoked: true };
  }, { status: 200, reauthentication: true, body: () => ({}) });
}

export async function createCustomerPersonalAccount(request: Request) {
  return customerAccountApi(request, "/v1/accounts", payload => {
    if (!payload || typeof payload !== "object" || !("id" in payload) || !("kind" in payload) || !("name" in payload) ||
      !isCustomerResourceId(payload.id) || payload.kind !== "personal" || !validAccountName(payload.name)) return null;
    return { id: payload.id, kind: payload.kind, name: payload.name };
  }, { status: 201, body: () => accountCreationBody(request) });
}

export async function readCustomerPrivacy(request: Request, accountId: string) {
  const valid = isCustomerResourceId(accountId) && !new URL(request.url).search;
  const path = valid ? `/v1/accounts/${accountId}/privacy-requests` as const : null;
  return readCustomerAccountApi(request, path, privacyStatusList);
}

export async function writeCustomerPrivacy(request: Request, accountId: string, operation: "request" | "export") {
  const validAccount = isCustomerResourceId(accountId);
  const isExport = operation === "export";
  const path = validAccount ? `/v1/accounts/${accountId}/${isExport ? "personal-data-export" : "privacy-requests"}` as const : null;
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  let kind: PrivacyRequestKind | undefined;
  const response = await customerAccountApi(request, path, payload => {
    if (isExport) return personalProfileExport(payload, accountId);
    return kind ? privacyReceipt(payload, kind) : null;
  }, {
    status: isExport ? 200 : 201,
    ...(isExport ? {} : { idempotencyKey, conflict: "IDEMPOTENCY_CONFLICT" }),
    reauthentication: true,
    body: async () => {
      if (new URL(request.url).search) return respond({ error: "INVALID_INPUT" }, 400);
      if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return respond({ error: "JSON_REQUIRED" }, 415);
      }
      if (!isExport && !/^[A-Za-z0-9._:-]{8,160}$/.test(idempotencyKey)) {
        return respond({ error: "IDEMPOTENCY_REQUIRED" }, 400);
      }
      try {
        const payload = await readBoundedJson(request, 512);
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return respond({ error: "INVALID_INPUT" }, 400);
        if (isExport && Object.keys(payload).length === 0) return {};
        if (!isExport && Object.keys(payload).every(key => key === "kind" || key === "replaces") &&
          "kind" in payload && isPrivacyRequestKind(payload.kind)) {
          const replaces = "replaces" in payload ? payload.replaces : undefined;
          if (replaces !== undefined && !isCustomerResourceId(replaces)) return respond({ error: "INVALID_INPUT" }, 400);
          kind = payload.kind;
          return { kind, ...(replaces ? { replaces } : {}) };
        }
        return respond({ error: "INVALID_INPUT" }, 400);
      } catch (error) {
        return error instanceof JsonRequestError && error.status === 413
          ? respond({ error: "BODY_TOO_LARGE" }, 413) : respond({ error: "INVALID_INPUT" }, 400);
      }
    },
  });
  if (isExport && response.ok) {
    response.headers.set("Content-Disposition", `attachment; filename="${customerAccountExportFilename}"`);
  }
  return response;
}

function validAccountName(name: unknown): name is string {
  return typeof name === "string" && name.trim().length > 0 && name.trim().length <= 160;
}

async function accountCreationBody(request: Request) {
  if (new URL(request.url).search) return respond({ error: "INVALID_INPUT" }, 400);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return respond({ error: "JSON_REQUIRED" }, 415);
  const reader = request.body?.getReader();
  if (!reader) return respond({ error: "INVALID_INPUT" }, 400);
  const bytes = new Uint8Array(2048);
  let offset = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.length) {
        await reader.cancel();
        return respond({ error: "BODY_TOO_LARGE" }, 413);
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
    if (payload && Object.keys(payload).length === 1 && validAccountName(payload.name)) return { name: payload.name.trim() };
    return respond({ error: "INVALID_INPUT" }, 400);
  } catch {
    return respond({ error: "INVALID_INPUT" }, 400);
  } finally {
    reader.releaseLock();
  }
}

async function customerAccountApi(
  request: Request,
  path: AccountApiPath | null,
  normalize: NormalizeAccountPayload,
  write?: AccountWrite,
) {
  const requestId = randomUUID();
  const sandboxEnabled = customerSandboxGlobalLogoutEnabled(process.env);
  const revokeAll = path === "/v1/security/revoke-all";
  const diagnosticRoute = revokeAll ? "revoke-all" : path === "/v1/accounts" && !write ? "accounts" : null;
  let observedUpstreamStatus: number | undefined;
  const attachId = (response: Response) => {
    response.headers.set("X-Request-ID", requestId);
    return response;
  };
  const send = (body: object, status: number) => {
    if (sandboxEnabled && diagnosticRoute) {
      console.info(JSON.stringify({ event: "customer_sandbox_auth_probe", requestId, route: diagnosticRoute, status,
        ...(observedUpstreamStatus === undefined ? {} : { upstreamStatus: observedUpstreamStatus }) }));
    }
    return attachId(respond(body, status));
  };
  const technicalFailure = (technicalClass: TechnicalClass, status = 503, upstreamStatus?: number, fields?: string[]) => {
    console.error(JSON.stringify({ event: "customer_api_failure", requestId, route: customerRouteType(request), technicalClass,
      ...(upstreamStatus === undefined ? {} : { upstreamStatus }), ...(fields ? { fields } : {}) }));
    const response = send({ error: "UNAVAILABLE" }, status);
    response.headers.set("X-Flexexa-Error-Class", technicalClass);
    return response;
  };

  if (revokeAll && !sandboxEnabled) return send({ error: "UNAVAILABLE" }, 404);
  const preview = inspectCustomerPreview(process.env);
  if (preview.state === "invalid") return technicalFailure("CONFIGURATION_INVALID", 404, undefined, preview.issues);
  if (preview.state === "disabled") return send({ error: "UNAVAILABLE" }, 404);
  const { config } = preview;

  const authorization = request.headers.get("authorization");
  if (!authorization || authorization.length >= 16391 || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization)) {
    return send({ error: "UNAUTHENTICATED" }, 401);
  }
  if (!path) return send({ error: "INVALID_INPUT" }, 400);
  if (write && !isSameOrigin(request)) {
    return send({ error: "ACCESS_DENIED" }, 403);
  }
  if (write && config.pilotAccounts) return send({ error: "ACCESS_DENIED" }, 403);

  const deadline = AbortSignal.timeout(10000);
  const signal = AbortSignal.any([request.signal, deadline]);
  let pilotAccount: string | undefined;
  if (config.pilotAccounts) {
    try {
      const auth = await fetch(new URL("/auth/v1/user", config.authUrl), {
        headers: { Authorization: authorization, apikey: config.publishableKey, Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (auth.status !== 200) {
        await auth.body?.cancel();
        if (auth.status === 401 || auth.status === 403 || auth.status === 400) {
          return send({ error: "UNAUTHENTICATED" }, 401);
        }
        return technicalFailure("AUTH_UNAVAILABLE", 503, auth.status);
      }
      const user: unknown = await auth.json().catch(() => {
        signal.throwIfAborted();
        return null;
      });
      if (!user || typeof user !== "object" || !("id" in user) || !isCustomerResourceId(user.id)) {
        return technicalFailure("AUTH_INVALID_RESPONSE", 503, auth.status);
      }
      pilotAccount = config.pilotAccounts.get(user.id.toLowerCase());
      if (!pilotAccount || (path !== "/v1/accounts" && path.split("/")[3]?.toLowerCase() !== pilotAccount)) {
        return send({ error: "ACCESS_DENIED" }, 403);
      }
      if (!("email" in user) || typeof user.email !== "string" || !user.email ||
        !("email_confirmed_at" in user) || typeof user.email_confirmed_at !== "string" ||
        !Number.isFinite(Date.parse(user.email_confirmed_at))) {
        return send({ error: "VERIFIED_EMAIL_REQUIRED" }, 403);
      }
    } catch {
      if (request.signal.aborted) return send({ error: "UNAVAILABLE" }, 503);
      return technicalFailure(deadline.aborted ? "AUTH_TIMEOUT" : "AUTH_TRANSPORT");
    }
  }
  try {
    const body = await write?.body();
    if (body instanceof Response) return attachId(body);
    const upstream = await fetch(new URL(path, config.apiUrl), {
      method: write ? "POST" : "GET",
      headers: { Authorization: authorization, Accept: "application/json",
        ...(write ? { "Content-Type": "application/json" } : {}),
        ...(write?.idempotencyKey ? { "Idempotency-Key": write.idempotencyKey } : {}) },
      ...(write ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      redirect: "error",
      signal,
    });
    observedUpstreamStatus = upstream.status;
    if (upstream.status === 401) return send({ error: "UNAUTHENTICATED" }, 401);
    if (upstream.status === 429) {
      const response = send({ error: "RATE_LIMITED" }, 429);
      const retry = upstream.headers.get("retry-after");
      if (retry && /^\d{1,5}$/.test(retry) && Number(retry) <= 86400) response.headers.set("Retry-After", retry);
      return response;
    }
    if (upstream.status === 404 && path.includes("/sessions/")) return send({ error: "NOT_FOUND" }, 404);
    if (upstream.status === 400 || upstream.status === 403) {
      const payload = await upstream.json().catch(() => {
        signal.throwIfAborted();
        return null;
      });
      if (upstream.status === 403) {
        const known = authErrors.includes(payload?.error) ||
          ((write?.reauthentication || path.endsWith("/privacy-requests")) && payload?.error === "REAUTHENTICATION_REQUIRED");
        const error = known ? payload.error : "ACCESS_DENIED";
        return send({ error }, 403);
      }
      if (payload?.error === "INVALID_CURSOR") return send({ error: "INVALID_CURSOR" }, 400);
    }
    if (upstream.status === 409 && write?.conflict) return send({ error: write.conflict }, 409);
    if (upstream.status === 409 && write?.status === 201) return send({ error: "PERSONAL_ACCOUNT_UNAVAILABLE" }, 409);
    if (!upstream.ok) return technicalFailure(upstream.status >= 500 ? "COMMERCE_UNAVAILABLE" : "COMMERCE_REJECTED", 503, upstream.status);
    if (write && upstream.status !== write.status) return technicalFailure("COMMERCE_INVALID_RESPONSE", 503, upstream.status);

    try {
      const payload = normalize(await upstream.json(), pilotAccount);
      return payload ? send(payload, write?.status ?? 200) : technicalFailure("COMMERCE_INVALID_RESPONSE", 503, upstream.status);
    } catch {
      if (request.signal.aborted) return send({ error: "UNAVAILABLE" }, 503);
      return technicalFailure(deadline.aborted ? "COMMERCE_TIMEOUT" : "COMMERCE_INVALID_RESPONSE", 503, upstream.status);
    }
  } catch {
    if (request.signal.aborted) return send({ error: "UNAVAILABLE" }, 503);
    return technicalFailure(deadline.aborted ? "COMMERCE_TIMEOUT" : "COMMERCE_TRANSPORT");
  }
}
