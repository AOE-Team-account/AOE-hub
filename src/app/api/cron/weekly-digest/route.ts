import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { runWeeklyDigest } from "@/lib/digest/run";
import { digestRunFailed } from "@/lib/digest/outcome";

export const runtime = "nodejs";
export const maxDuration = 300;

// The weekly best-posts email. Called once a week by .github/workflows/scheduled-jobs.yml with
// "Authorization: Bearer <CRON_SECRET>" (repository secrets SITE_URL and CRON_SECRET; the hub's
// CRON_SECRET setting must hold the same value). Nobody else can run it. It needs BREVO_API_KEY
// in the hub's settings; without it the job fails on purpose (503) so the missing key is noticed.
// ?dry=1 counts who WOULD get an email and sends nothing.
// A member is emailed only if they opted in, no parent or guardian switched it off, and not in the last 6 days.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runWeeklyDigest({ dry: new URL(request.url).searchParams.get("dry") === "1", budgetMs: 240_000 });
    // DG-5: one bad address does not fail the job. The job fails (502) only when the failures are systemic
    // (nothing sent while sends failed) or when a handled member could not be recorded.
    return NextResponse.json(result, { status: digestRunFailed(result) ? 502 : 200 });
  } catch (err) {
    if (err instanceof Error && err.message === "not_configured") {
      return NextResponse.json({ error: "BREVO_API_KEY or SITE_URL is not set." }, { status: 503 });
    }
    console.error("weekly-digest failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The weekly email job failed." }, { status: 500 });
  }
}
