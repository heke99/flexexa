import { readCustomerAccountApi } from "@/lib/customer-account-api";
import { customerSessionListPath, normalizeCustomerSessions } from "@/lib/customer-sessions";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  const query = new URL(request.url).searchParams;
  return readCustomerAccountApi(request, customerSessionListPath(accountId, query), payload => {
    const page = normalizeCustomerSessions(payload);
    return page?.nextCursor === query.get("after") ? null : page;
  });
}
