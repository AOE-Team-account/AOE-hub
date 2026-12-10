import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { isCronRequest } from "@/lib/server-secrets";

export const runtime = "nodejs";

// Privacy Policy section 10: when the Creator removes an email from the block list, a record of the
// removed entry is kept for 1 year (it no longer blocks anything), then deleted. This job does the
// deleting. It is called once a day by .github/workflows/scheduled-jobs.yml with
// "Authorization: Bearer <CRON_SECRET>" (the repository secrets SITE_URL and CRON_SECRET must be set;
// the hub's CRON_SECRET setting must hold the same value). Nobody else can run it.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { data, error } = await createServiceRoleClient().rpc("purge_blocked_emails_removed");
  if (error) {
    console.error("purge-blocked-email-records failed:", error.message);
    return NextResponse.json({ error: "Could not purge." }, { status: 500 });
  }
  return NextResponse.json({ removed: typeof data === "number" ? data : 0 });
}
