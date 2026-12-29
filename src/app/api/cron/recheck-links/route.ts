import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { recheckLinks } from "@/lib/links/recheck";

export const runtime = "nodejs";
export const maxDuration = 300;

// Daily re-check of every posted link and the list of new member websites.
// It also runs by itself at the end of the daily sync-link-blocklist job.
export async function POST(request: Request) {
  if (!isCronRequest(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await recheckLinks({ onlyPending: new URL(request.url).searchParams.get("pending") === "1" }));
  } catch (err) {
    console.error("Link re-check failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The link re-check failed." }, { status: 500 });
  }
}
