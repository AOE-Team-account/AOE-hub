import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { getSetting } from "./settings";

// Shared by every automatic Buzzora news writer: the AI news job and the Pipi
// #buzzora-news Slack import. Hand-written team posts (is_ai = false) do not count.
// buzzora_daily_cap is retired and ignored. The day starts at 00:00 UTC.
export const BUZZORA_NEWS_DAILY_MAX = 2;

export interface BuzzoraNewsCap {
  cap: number;
  count: number;
  remaining: number;
}

export function buzzoraDayWindowUtc(now: number = Date.now()): { start: string; end: string } {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  return { start: start.toISOString(), end: new Date(start.getTime() + 86_400_000).toISOString() };
}

export async function getBuzzoraNewsCap(): Promise<BuzzoraNewsCap> {
  const raw = Number(await getSetting("buzzora_news_daily_cap", BUZZORA_NEWS_DAILY_MAX));
  const cap = Number.isFinite(raw) ? Math.max(0, Math.min(BUZZORA_NEWS_DAILY_MAX, Math.floor(raw))) : BUZZORA_NEWS_DAILY_MAX;
  const { start, end } = buzzoraDayWindowUtc();
  const { count, error } = await createServiceRoleClient()
    .from("experience_posts")
    .select("id", { count: "exact", head: true })
    .eq("board", "buzzora")
    .eq("is_ai", true)
    .gte("created_at", start)
    .lt("created_at", end);
  // Never treat an unreadable count as zero: that could add more posts than allowed.
  if (error || count === null || count === undefined) throw new Error("Could not count today's Buzzora news posts.");
  return { cap, count, remaining: Math.max(0, cap - count) };
}

export function buzzoraNewsCapLine(s: BuzzoraNewsCap): string {
  return `buzzora news: daily cap reached (${s.count}/${s.cap} today, UTC); skipping. Next day starts ${buzzoraDayWindowUtc().end}.`;
}

// Serialize the final check and insert in this server process, across both writers.
const lockKey = Symbol.for("aoehub.buzzora.news-cap");
const g = globalThis as typeof globalThis & { [lockKey]?: Promise<void> };

export function withBuzzoraNewsCap<T>(
  work: () => Promise<T>,
  blocked: (state: BuzzoraNewsCap) => Promise<T> | T,
  readCap: () => Promise<BuzzoraNewsCap> = getBuzzoraNewsCap,
  previewCount = 0,
): Promise<T> {
  const previous = g[lockKey] ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    const state = await readCap();
    if (state.count + previewCount >= state.cap) {
      if (previewCount > 0) {
        const combined = { ...state, count: state.count + previewCount, remaining: 0 };
        console.log(buzzoraNewsCapLine(combined));
        return blocked(combined);
      }
      console.log(buzzoraNewsCapLine(state));
      return blocked(state);
    }
    return work();
  });
  g[lockKey] = current.then(() => undefined, () => undefined);
  return current;
}
