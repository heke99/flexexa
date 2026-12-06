import { readCustomerPrivacy, writeCustomerPrivacy } from "@/lib/customer-account-api";

export async function POST(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  return writeCustomerPrivacy(request, (await params).accountId, "request");
}

export async function GET(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  return readCustomerPrivacy(request, (await params).accountId);
}
