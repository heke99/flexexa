import { isCustomerResourceId } from "./customer-accounts.ts";

export type PrivacyRequestKind = "access" | "erasure";

export function isPrivacyRequestKind(kind: unknown): kind is PrivacyRequestKind {
  return kind === "access" || kind === "erasure";
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function privacyReceipt(value: unknown, kind: PrivacyRequestKind) {
  if (!record(value) || value.status !== "received" || value.kind !== kind || !isCustomerResourceId(value.reference)) return null;
  return { status: "received", reference: value.reference, kind } as const;
}

export function personalProfileExport(value: unknown, accountId: string) {
  if (!record(value) || value.version !== 1 || !timestamp(value.generatedAt)) return null;
  const { account, profile } = value;
  if (!record(account) || account.id !== accountId || account.kind !== "personal" ||
      typeof account.name !== "string" || account.name.trim().length === 0 || account.name.length > 160 ||
      !timestamp(account.createdAt) || !record(profile) ||
      typeof profile.email !== "string" || profile.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(profile.email)) return null;
  return {
    version: 1, generatedAt: value.generatedAt,
    account: { id: accountId, kind: "personal", name: account.name, createdAt: account.createdAt },
    profile: { email: profile.email },
  } as const;
}
