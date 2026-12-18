import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { runUnresolvedReportsEmail } from "@/lib/moderation/unresolved-reports-email";

export const runtime = "nodejs";
export const maxDuration = 300;

// Daily reminder email to Creator, Watchers, and Deacons (post/comment/avatar reports only
// for Deacons) when there is at least one unresolved report in their scope. Sends nothing
// when all reports are handled. Called by .github/workflows/scheduled-jobs.yml with
// "Authorization: Bearer <CRON_SECRET>". ?dry=1 counts recipients without sending.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const dry = new URL(request.url).searchParams.get("dry") === "1";
    const result = await runUnresolvedReportsEmail({ dry, budgetMs: 240_000 });
    const broken = result.sent === 0 && result.failed > 0;
    return NextResponse.json(result, { status: broken ? 502 : 200 });
  } catch (err) {
    if (err instanceof Error && err.message === "not_configured") {
      return NextResponse.json({ error: "BREVO_API_KEY or SITE_URL is not set." }, { status: 503 });
    }
    console.error("unresolved-reports email failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The daily unresolved reports email job failed." }, { status: 500 });
  }
}
