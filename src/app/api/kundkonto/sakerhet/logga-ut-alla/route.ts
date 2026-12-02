import { revokeCustomerSandboxSessions } from "@/lib/customer-account-api";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return revokeCustomerSandboxSessions(request);
}
