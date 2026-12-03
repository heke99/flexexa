import { NextResponse } from "next/server";
import { ApplicationError, reportApplicationFailure, rpc, sendPendingEmails } from "@/domains/applications/server";

export const maxDuration = 120;
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Nekad åtkomst" }, { status: 401, headers });
  }

  try {
    const cleanup = await rpc<unknown>("cleanup");
    if (!cleanup || typeof cleanup !== "object" || !("ok" in cleanup) || cleanup.ok !== true) {
      throw new ApplicationError("INVALID_CLEANUP_RECEIPT", 502);
    }
    const processed = await sendPendingEmails(5);
    console.info(JSON.stringify({ event: "applications.cron.completed", processed }));
    return NextResponse.json({ processed }, { headers });
  } catch (error) {
    const { failure, requestId, headers: failureHeaders } = reportApplicationFailure("cron", error);
    return NextResponse.json({ error: "Kön kräver nytt försök", requestId }, { status: failure.status, headers: failureHeaders });
  }
}
