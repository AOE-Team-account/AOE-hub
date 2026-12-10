import { NextResponse } from "next/server";
import { isCrossSiteRequest } from "@/lib/age";

// Same-site check for routes that change or reveal private data (BL-30). A browser tells us
// where a request came from (Sec-Fetch-Site, Origin or Referer); a request from another site
// is refused. Requests with none of those headers (scripts, tools) pass this check, but they
// still need the Creator's own session cookie, which another site's page cannot send.
export function refuseCrossSite(request: Request): NextResponse | null {
  const cross = isCrossSiteRequest({
    secFetchSite: request.headers.get("sec-fetch-site"),
    origin: request.headers.get("origin"),
    referer: request.headers.get("referer"),
    host: request.headers.get("host"),
  });
  return cross ? NextResponse.json({ error: "Not allowed." }, { status: 403 }) : null;
}
