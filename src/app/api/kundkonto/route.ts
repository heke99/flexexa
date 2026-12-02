import { createCustomerPersonalAccount, readCustomerAccountList } from "@/lib/customer-account-api";
import { accountRoleLabels, isCustomerResourceId, type CustomerAccount } from "@/lib/customer-accounts";

export const dynamic = "force-dynamic";

export const POST = createCustomerPersonalAccount;

export function GET(request: Request) {
  return readCustomerAccountList(request, (payload, pilotAccount) => {
    if (!payload || typeof payload !== "object" || !("items" in payload) || !Array.isArray(payload.items)) return null;
    const items: CustomerAccount[] = [];
    for (const account of payload.items) {
      if (!account || !isCustomerResourceId(account.id) || typeof account.name !== "string" ||
        !["personal", "business"].includes(account.kind) || !Object.hasOwn(accountRoleLabels, account.role)) {
        return null;
      }
      if (!pilotAccount || account.id.toLowerCase() === pilotAccount) {
        items.push({ id: account.id, name: account.name, kind: account.kind, role: account.role });
      }
    }
    if (pilotAccount && items.length > 1) return null;
    return { items };
  });
}
