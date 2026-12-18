import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { extractFeedDomains } from "@/lib/links/safety";

export const runtime = "nodejs";
export const maxDuration = 120;

interface FeedSpec {
  source: "urlhaus" | "openphish";
  url: string;
  reason: string;
  maxDomains: number;
}

const FEEDS: readonly FeedSpec[] = [
  {
    source: "urlhaus",
    url: "https://urlhaus.abuse.ch/downloads/text_online/",
    reason: "URLHaus public malware feed",
    maxDomains: 4000,
  },
  {
    source: "openphish",
    url: "https://openphish.com/feed.txt",
    reason: "OpenPhish public phishing feed",
    maxDomains: 2000,
  },
];

interface FeedOutcome {
  source: FeedSpec["source"];
  ok: boolean;
  fetched: number;
  inserted?: number;
  removed?: number;
  total?: number;
  error?: string;
}

// Daily free public phishing/malware blocklist sync (no API key).
// Fetches URLHaus and OpenPhish with timeouts and syncs unique domains into
// public.blocked_links tagged with source = "urlhaus" | "openphish".
// Never touches or overwrites staff-added "manual" entries.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const dry = new URL(request.url).searchParams.get("dry") === "1";
  const db = createServiceRoleClient();
  const outcomes: FeedOutcome[] = [];

  for (const feed of FEEDS) {
    try {
      const res = await fetch(feed.url, {
        headers: { "user-agent": "AOEhub-LinkSafety/1.0" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "HTTP " + res.status });
        continue;
      }
      const text = await res.text();
      const domains = extractFeedDomains(text, feed.maxDomains);
      if (domains.length === 0) {
        outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "empty_feed" });
        continue;
      }
      if (dry) {
        outcomes.push({ source: feed.source, ok: true, fetched: domains.length });
        continue;
      }
      const { data, error } = await db.rpc("sync_blocked_links_feed", {
        p_source: feed.source,
        p_domains: domains,
        p_reason: feed.reason,
      });
      if (error) {
        outcomes.push({ source: feed.source, ok: false, fetched: domains.length, error: "db_sync_failed" });
        continue;
      }
      const row = (Array.isArray(data) ? data[0] : data) as { inserted_count?: number; removed_count?: number; total_source_count?: number } | null;
      outcomes.push({
        source: feed.source,
        ok: true,
        fetched: domains.length,
        inserted: row?.inserted_count ?? 0,
        removed: row?.removed_count ?? 0,
        total: row?.total_source_count ?? domains.length,
      });
    } catch (err) {
      console.error("sync-link-blocklist feed failed:", feed.source, err instanceof Error ? err.message : err);
      outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "fetch_failed" });
    }
  }

  const anyOk = outcomes.some((o) => o.ok);
  return NextResponse.json({ dry, outcomes }, { status: anyOk ? 200 : 502 });
}
