import { NextResponse } from "next/server";
import { checkB2Storage, checkStorage } from "@/lib/storage/watch";
import { isCronRequest } from "@/lib/server-secrets";

export const runtime = "nodejs";
export const maxDuration = 120;

// Run once a day by the scheduled-jobs workflow (Authorization: Bearer CRON_SECRET).
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const [r2, b2] = await Promise.allSettled([checkStorage(), checkB2Storage()]);
    if (b2.status === "rejected") console.error("B2 storage check failed:", b2.reason instanceof Error ? b2.reason.message : b2.reason);
    if (r2.status === "rejected") throw r2.reason;
    const r = r2.value;
    return NextResponse.json({ bytes: r.bytes, objects: r.objects, level: r.level, alerted: r.alerted, b2: b2.status === "fulfilled" ? b2.value : { error: "b2-check-failed" } });
  } catch (err) {
    console.error("Storage check failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The storage check failed." }, { status: 500 });
  }
}
