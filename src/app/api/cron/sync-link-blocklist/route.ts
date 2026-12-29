import { NextResponse } from "next/server";
import { isCronRequest } from "@/lib/server-secrets";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { extractFeedEntries, urlhausApiToText } from "@/lib/links/safety";
import { isSharedHost } from "@/lib/links/shared-hosts";
import { recheckLinks } from "@/lib/links/recheck";

export const runtime = "nodejs";
export const maxDuration = 120;

interface FeedSpec {
  source: "urlhaus" | "openphish";
  url: string;
  reason: string;
  maxDomains: number;
  needsKey?: boolean;
}

// abuse.ch has required a free Auth-Key since Oct 21, 2026. Without URLHAUS_AUTH_KEY this feed is skipped.
const urlhausKey = () => (process.env.URLHAUS_AUTH_KEY || "").trim();

const FEEDS: readonly FeedSpec[] = [
  {
    source: "urlhaus",
    url: "https://urlhaus-api.abuse.ch/v1/urls/recent/limit/1000/",
    needsKey: true,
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
  skipped?: boolean;
  exactUrls?: number;
}

// Daily free public phishing/malware blocklist sync.
// Fetches URLHaus (only with a key) and OpenPhish and syncs them into public.blocked_links
// tagged with source = "urlhaus" | "openphish". On approved sites only the exact address is
// blocked. Never touches or overwrites staff-added "manual" entries.
// Afterwards every posted link is checked again.
export async function POST(request: Request) {
  if (!isCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const dry = new URL(request.url).searchParams.get("dry") === "1";
  const db = createServiceRoleClient();
  const outcomes: FeedOutcome[] = [];
  const hosts = await db.from("approved_link_hosts").select("host").eq("active", true);
  // Without the approved list we could shut a whole trusted site, so sync nothing.
  if (hosts.error) return NextResponse.json({ error: "Could not read the approved sites." }, { status: 500 });
  const approvedHosts = ((hosts.data ?? []) as { host: string }[]).map((h) => h.host);

  for (const feed of FEEDS) {
    const key = feed.needsKey ? urlhausKey() : "";
    if (feed.needsKey && !key) {
      outcomes.push({ source: feed.source, ok: true, skipped: true, fetched: 0 });
      continue;
    }
    try {
      const res = await fetch(feed.url, {
        headers: { "user-agent": "AOEhub-LinkSafety/1.0", ...(key ? { "Auth-Key": key } : {}) },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "HTTP " + res.status });
        continue;
      }
      const text = feed.needsKey ? urlhausApiToText(await res.json()) : await res.text();
      const { domains, urls } = extractFeedEntries(text, { maxDomains: feed.maxDomains, approvedHosts, isShared: isSharedHost });
      const total = domains.length + urls.length;
      if (total === 0) {
        outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "empty_feed" });
        continue;
      }
      if (dry) {
        outcomes.push({ source: feed.source, ok: true, fetched: total, exactUrls: urls.length });
        continue;
      }
      const { data, error } = await db.rpc("sync_blocked_links_feed_entries", {
        p_source: feed.source,
        p_domains: domains,
        p_urls: urls,
        p_reason: feed.reason,
      });
      if (error) {
        outcomes.push({ source: feed.source, ok: false, fetched: total, error: "db_sync_failed" });
        continue;
      }
      const row = (Array.isArray(data) ? data[0] : data) as { inserted_count?: number; removed_count?: number; total_source_count?: number } | null;
      outcomes.push({
        source: feed.source,
        ok: true,
        fetched: total,
        inserted: row?.inserted_count ?? 0,
        removed: row?.removed_count ?? 0,
        total: row?.total_source_count ?? total,
      });
    } catch (err) {
      console.error("sync-link-blocklist feed failed:", feed.source, err instanceof Error ? err.message : err);
      outcomes.push({ source: feed.source, ok: false, fetched: 0, error: "fetch_failed" });
    }
  }

  const anyOk = outcomes.some((o) => o.ok && !o.skipped);
  const recheck = dry ? null : await recheckLinks().catch((err) => {
    console.error("Link re-check failed:", err instanceof Error ? err.message : err);
    return { error: "recheck_failed" };
  });
  return NextResponse.json({ dry, outcomes, recheck }, { status: anyOk ? 200 : 502 });
}
