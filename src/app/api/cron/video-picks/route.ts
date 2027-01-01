import { NextResponse } from "next/server";
import { runVideoPicks } from "@/lib/buzzora/video-picks";
import { isCronRequest } from "@/lib/server-secrets";

export const runtime = "nodejs";
export const maxDuration = 600;

// The weekly "Videos" job. The daily timer still calls it (CRON_SECRET, like the other cron routes).
// When this week’s cap is reached it returns success without searching. ?dry=1 shows what it WOULD post.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const q = new URL(request.url).searchParams;
  try {
    return NextResponse.json(await runVideoPicks({ dry: q.get("dry") === "1", maxPosts: q.get("max") ? Number(q.get("max")) : undefined }));
  } catch (err) {
    console.error("video picks job failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "The video picks job failed." }, { status: 500 });
  }
}
