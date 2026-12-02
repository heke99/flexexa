import { cookies } from "next/headers";
import { boundInventoryToken, adminInventoryCookie } from "@/domains/applications/admin-mfa";
import { randomUUID } from "node:crypto";
import { adminRpc, ApplicationError, reportApplicationFailure } from "@/domains/applications/server";
import { isCustomerResourceId } from "@/lib/customer-accounts";

export const dynamic = "force-dynamic";
const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Authorization, Cookie" };

function inventoryResponse(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("mode" in payload) || payload.mode !== "live" ||
    !("generated_at" in payload) || typeof payload.generated_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(payload.generated_at) ||
    !Number.isFinite(Date.parse(payload.generated_at)) ||
    !("has_more" in payload) || typeof payload.has_more !== "boolean" ||
    !("companies" in payload) || !Array.isArray(payload.companies) || payload.companies.length > 1000) return null;
  const companies = [];
  const ids = new Set<string>();
  for (const row of payload.companies) {
    if (!row || !isCustomerResourceId(row.tenant_id) || ids.has(row.tenant_id) ||
      typeof row.label !== "string" || !Number.isSafeInteger(row.asset_count) || row.asset_count < 0) return null;
    ids.add(row.tenant_id);
    companies.push({ tenant_id: row.tenant_id, label: row.label, asset_count: row.asset_count });
  }
  return { generated_at: payload.generated_at, mode: payload.mode, companies, has_more: payload.has_more };
}

export async function GET(request: Request) {
  const bearer = request.headers.get("authorization");
  if (bearer !== null && !bearer.startsWith("Bearer ")) {
    return Response.json({ error: "UNAUTHENTICATED" }, { status: 401, headers: privateHeaders });
  }
  const correlation = randomUUID();
  try {
    const stored = bearer === null ? await cookies() : null;
    const token = bearer !== null ? bearer.slice(7)
      : boundInventoryToken(stored?.get("flexexa_admin")?.value, stored?.get(adminInventoryCookie)?.value);
    if (!token) return Response.json({ error:"UNAUTHENTICATED" }, { status:401, headers:privateHeaders });
    if (new URL(request.url).search) {
      return Response.json({ error: "INVALID_INPUT" }, { status: 400, headers: privateHeaders });
    }
    const result = inventoryResponse(await adminRpc<unknown>("platform_inventory", token, { correlation_id: correlation }));
    if (!result) throw new ApplicationError("INVALID_INVENTORY_RESPONSE", 502);
    return Response.json(result, { headers: privateHeaders });
  } catch (error) {
    const { failure, requestId, headers } = reportApplicationFailure("platform_inventory", error);
    for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
    return Response.json({
      error: failure.status === 401 || failure.status === 403 ? failure.code : "INVENTORY_UNAVAILABLE",
      requestId,
    }, { status: failure.status, headers });
  }
}
