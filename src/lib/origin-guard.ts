import { NextResponse } from "next/server";
import { isCrossSiteRequest } from "@/lib/age";
import { originMatchesRequest } from "@/lib/origin-match";

// Same-site check for routes that change or reveal private data (BL-30, BL-31). A browser tells us
// where a request came from (Sec-Fetch-Site, Origin or Referer); a request from another site is
// refused. When an Origin header is present it must match this hub's own origin exactly (scheme and
// host), even if Sec-Fetch-Site says "same-site": a sibling address such as play.aoe.ai is
// "same-site" but is not this hub. Requests with none of those headers (scripts, tools) pass this
// check, but they still need the Creator's own session cookie, which another site's page cannot send.

export function refuseCrossSite(request: Request): NextResponse | null {
  const cross = isCrossSiteRequest({
    secFetchSite: request.headers.get("sec-fetch-site"),
    origin: request.headers.get("origin"),
    referer: request.headers.get("referer"),
    host: request.headers.get("host"),
  });
  const mismatch = !originMatchesRequest(request);
  return cross || mismatch ? NextResponse.json({ error: "Not allowed." }, { status: 403 }) : null;
}
