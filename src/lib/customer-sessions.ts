import { isCustomerResourceId } from "./customer-accounts.ts";

const sessionStatuses = ["pending", "uncertain", "charging", "stopping", "completed", "failed"] as const;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const pageSize = 10;

export type CustomerSession = {
  id: string;
  status: typeof sessionStatuses[number];
  createdAt: string;
  updatedAt: string;
};
export type CustomerSessionPage = { items: CustomerSession[]; nextCursor?: string };
export type CustomerSessionListPath = `/v1/accounts/${string}/sessions?limit=10${"" | `&after=${string}`}`;

function isCursor(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}

export function customerSessionListPath(accountId: string, query: URLSearchParams): CustomerSessionListPath | null {
  if (!isCustomerResourceId(accountId)) return null;
  if (query.size === 0) return `/v1/accounts/${accountId}/sessions?limit=${pageSize}`;
  const after = query.get("after");
  if (query.size !== 1 || !isCursor(after)) return null;
  const params = new URLSearchParams({ limit: String(pageSize), after });
  return `/v1/accounts/${accountId}/sessions?${params}` as CustomerSessionListPath;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && timestamp.test(value) && Number.isFinite(Date.parse(value));
}

export function normalizeCustomerSession(payload: unknown): CustomerSession | null {
  if (!payload || typeof payload !== "object" || !("id" in payload) || !("status" in payload) ||
    !("created_at" in payload) || !("updated_at" in payload) || !isCustomerResourceId(payload.id) ||
    !isTimestamp(payload.created_at) || !isTimestamp(payload.updated_at)) return null;
  const status = sessionStatuses.find(value => value === payload.status);
  if (!status) return null;
  return { id: payload.id, status, createdAt: payload.created_at, updatedAt: payload.updated_at };
}

export function normalizeCustomerSessions(payload: unknown): CustomerSessionPage | null {
  if (!payload || typeof payload !== "object" || !("items" in payload) ||
    !Array.isArray(payload.items) || payload.items.length > pageSize) return null;
  const cursor = "nextCursor" in payload ? payload.nextCursor : null;
  if (cursor !== null && (!isCursor(cursor) || payload.items.length !== pageSize)) return null;

  const items: CustomerSession[] = [];
  const ids = new Set<string>();
  for (const entry of payload.items) {
    const item = normalizeCustomerSession(entry);
    if (!item || ids.has(item.id.toLowerCase())) return null;
    ids.add(item.id.toLowerCase());
    items.push(item);
  }
  return cursor === null ? { items } : { items, nextCursor: cursor };
}
