import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { runAnswererDigest } from "@/lib/digest/answerer";

export const runtime = "nodejs";
export const maxDuration = 300;

// The Answerers' daily email of new questions. Called once a day by .github/workflows/scheduled-jobs.yml with
// "Authorization: Bearer <CRON_SECRET>", like the weekly email. Nobody else can run it. Needs BREVO_API_KEY
// (503 without it). ?dry=1 counts who WOULD get an email and sends nothing.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runAnswererDigest({ dry: new URL(request.url).searchParams.get("dry") === "1", budgetMs: 240_000 });
    const broken = result.sent === 0 && result.failed > 0;
    return NextResponse.json(result, { status: broken ? 502 : 200 });
  } catch (err) {
    if (err instanceof Error && err.message === "not_configured") {
      return NextResponse.json({ error: "BREVO_API_KEY or SITE_URL is not set." }, { status: 503 });
    }
    console.error("answerer-digest failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The daily questions email job failed." }, { status: 500 });
  }
}
