// Data-access layer for the Experience Board — queries the real
// `experience_posts` and `comments` tables.

import { createClient } from "@/lib/supabase/server";
import { shownPinnedPostIds } from "./pinned";
import { PINNED_SHOWN } from "@/lib/pins/rotate";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { PUBLIC_PROFILE_COLUMNS, publicDisplayName, userFromProfileRow, type ProfileRow } from "@/lib/profile";
import { cleanHtml } from "@/lib/html/sanitize";
import type { ExperiencePost, Comment, BuzzKind, BuzzSource, VideoPlatform, PosterAvatar } from "@/lib/types";
import { mediaFor } from "./media";
import { nestComments, type CommentRow } from "./comments";

interface ExperiencePostRow {
  id: string;
  author_id: string;
  category: ExperiencePost["category"] | null;
  custom_kind?: string | null;
  title: string | null;
  body: string;
  views: number;
  likes_count?: number | null;
  pinned: boolean;
  is_announcement: boolean;
  created_at: string;
  made_with_ai: boolean | null;
  board?: "experience" | "buzzora" | null;
  buzz_kind?: BuzzKind | null;
  country?: string | null;
  sources?: BuzzSource[] | null;
  is_ai?: boolean | null;
  link_url?: string | null;
  link_platform?: VideoPlatform | null;
  body_html?: string | null;
  body_format?: "markdown" | "html" | null;
}

function fromRow(row: ExperiencePostRow, replyCount: number): ExperiencePost {
  return {
    id: row.id,
    authorId: row.author_id,
    category: row.category ?? "just-sharing",
    customKind: row.custom_kind ?? undefined,
    title: row.title ?? undefined,
    body: row.body,
    // Cleaned AGAIN here (defense in depth): only allowlisted HTML ever reaches the page.
    bodyHtml: row.body_format === "html" && row.body_html ? cleanHtml(row.body_html) || undefined : undefined,
    views: row.views,
    likesCount: row.likes_count ?? 0,
    replyCount,
    createdAt: row.created_at,
    pinned: row.pinned,
    isAnnouncement: row.is_announcement,
    madeWithAi: row.made_with_ai ?? false,
    board: row.board ?? "experience",
    buzzKind: row.buzz_kind ?? undefined,
    country: row.country ?? undefined,
    sources: Array.isArray(row.sources) ? row.sources : undefined,
    isAi: row.is_ai ?? false,
    linkUrl: row.link_url ?? undefined,
    linkPlatform: row.link_platform ?? undefined,
  };
}

// Columns visitors and members may read (migration 49 hides posted_by, deleted_by and
// deleted_reason), so never select("*") here.
const POST_COLUMNS =
  "id, author_id, category, title, body, views, likes_count, pinned, is_announcement, created_at, deleted_at, made_with_ai, board, buzz_kind, country, sources, is_ai, link_url, link_platform, custom_kind";

// A single post also reads its editor formatting (migration 55); lists only need the plain text.
const POST_DETAIL_COLUMNS = POST_COLUMNS + ", body_html, body_format";

// Comment columns visitors and members may read (migration 50 hides deleted_by and deleted_reason).
const COMMENT_COLUMNS =
  "id, parent_type, parent_id, parent_comment_id, author_id, type, body, body_html, body_format, created_at, updated_at, deleted_at";

async function replyCountsFor(postIds: string[]): Promise<Record<string, number>> {
  if (postIds.length === 0) return {};
  const supabase = await createClient();
  const { data } = await supabase
    .from("comments")
    .select("parent_id")
    .eq("parent_type", "experience-post")
    .in("parent_id", postIds);

  const counts: Record<string, number> = {};
  for (const row of data ?? []) {
    counts[row.parent_id] = (counts[row.parent_id] ?? 0) + 1;
  }
  return counts;
}

export const EXPERIENCE_PAGE_SIZE = 20;

export function parseExcludedIds(raw: string): string[] | null {
  if (raw === "") return [];
  const ids = [...new Set(raw.split(","))];
  if (ids.length > 3 || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) return null;
  return ids;
}

export async function listExperiencePostsPage(opts: { limit?: number; offset?: number; excludeIds?: readonly string[]; excludeShownPins?: boolean } = {}): Promise<{ posts: ExperiencePost[]; hasMore: boolean }> {
  const limit = Math.min(50, Math.max(1, Math.floor(opts.limit ?? EXPERIENCE_PAGE_SIZE)));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const supabase = await createClient();
  // On the first page, read the pinned selection alongside the feed to avoid another wait.
  const parallelPins = opts.excludeShownPins && offset === 0 ? shownPinnedPostIds() : null;
  // Ask for one extra row so we know whether another page exists without a count query.
  let query = supabase
    .from("experience_posts")
    .select(POST_COLUMNS)
    .eq("board", "experience");
  // Exclude in the database, before paging, so every page is full and offsets stay correct.
  if (opts.excludeIds?.length) query = query.not("id", "in", "(" + opts.excludeIds.join(",") + ")");
  const { data } = await query
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit + (parallelPins ? PINNED_SHOWN : 0));

  let all = (data ?? []) as ExperiencePostRow[];
  if (parallelPins) {
    const excluded = new Set(await parallelPins);
    all = all.filter((row) => !excluded.has(row.id));
  }
  const hasMore = all.length > limit;
  const rows = hasMore ? all.slice(0, limit) : all;
  const ids = rows.map((r) => r.id);
  const [counts, media] = await Promise.all([replyCountsFor(ids), mediaFor("experience", ids)]);
  const posts = rows.map((row) => ({ ...fromRow(row, counts[row.id] ?? 0), imageId: media[row.id]?.find((m) => m.kind === "image")?.id }));
  return { posts, hasMore };
}

export async function listExperiencePosts(): Promise<ExperiencePost[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("experience_posts")
    .select(POST_COLUMNS)
    .eq("board", "experience")
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false });

  const rows = (data ?? []) as ExperiencePostRow[];
  const ids = rows.map((r) => r.id);
  const [counts, media] = await Promise.all([replyCountsFor(ids), mediaFor("experience", ids)]);
  return rows.map((row) => ({ ...fromRow(row, counts[row.id] ?? 0), imageId: media[row.id]?.find((m) => m.kind === "image")?.id }));
}

/** Resolve public avatar info for human-written Buzzora posts (is_ai = false) safely server-side.
 *  posted_by is hidden from client queries (migration 49), so we look it up with service_role
 *  and return ONLY public profile columns (avatar_path, display name, initials, frame). AI posts
 *  never get a personal photo. */
async function buzzoraPosterAvatars(postIds: string[]): Promise<Record<string, PosterAvatar>> {
  if (postIds.length === 0) return {};
  try {
    const svc = createServiceRoleClient();
    const { data: rows } = await svc
      .from("experience_posts")
      .select("id, posted_by")
      .in("id", postIds)
      .eq("board", "buzzora")
      .eq("is_ai", false)
      .not("posted_by", "is", null);
    const pairs = (rows ?? []).filter((r): r is { id: string; posted_by: string } => typeof r.posted_by === "string" && r.posted_by.length > 0);
    if (pairs.length === 0) return {};
    const posterIds = [...new Set(pairs.map((p) => p.posted_by))];
    const { data: profiles } = await svc.from("profiles").select(PUBLIC_PROFILE_COLUMNS).in("id", posterIds);
    const byUser = new Map<string, PosterAvatar>();
    for (const row of (profiles ?? []) as ProfileRow[]) {
      const u = userFromProfileRow(row);
      byUser.set(u.id, { userId: u.id, name: publicDisplayName(u), initials: u.initials, avatarV: u.avatarV, avatarRingV: u.avatarRingV, frame: u.frame });
    }
    const out: Record<string, PosterAvatar> = {};
    for (const p of pairs) {
      const av = byUser.get(p.posted_by);
      if (av) out[p.id] = av;
    }
    return out;
  } catch {
    return {};
  }
}

/** The Buzzora Board: newest first. Tabs and the country filter are applied in the page. */
export async function listBuzzoraPosts(): Promise<ExperiencePost[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("experience_posts").select(POST_COLUMNS).eq("board", "buzzora").order("pinned", { ascending: false }).order("created_at", { ascending: false }).limit(300);
  const rows = (data ?? []) as ExperiencePostRow[];
  const ids = rows.map((r) => r.id);
  const humanIds = rows.filter((r) => !r.is_ai).map((r) => r.id);
  const [counts, posterAvatars] = await Promise.all([replyCountsFor(ids), buzzoraPosterAvatars(humanIds)]);
  return rows.map((row) => ({ ...fromRow(row, counts[row.id] ?? 0), posterAvatar: row.is_ai ? undefined : posterAvatars[row.id] }));
}

export async function getExperiencePostById(id: string): Promise<ExperiencePost | undefined> {
  const supabase = await createClient();
  const { data } = await supabase.from("experience_posts").select(POST_DETAIL_COLUMNS).eq("id", id).single();
  if (!data) return undefined;
  const row = data as unknown as ExperiencePostRow;
  const [counts, media, posterAvatars] = await Promise.all([
    replyCountsFor([id]),
    mediaFor("experience", [id]),
    row.board === "buzzora" && !row.is_ai ? buzzoraPosterAvatars([id]) : Promise.resolve({} as Record<string, PosterAvatar>),
  ]);
  return {
    ...fromRow(row, counts[id] ?? 0),
    imageId: media[id]?.find((m) => m.kind === "image")?.id,
    media: media[id] ?? [],
    posterAvatar: row.board === "buzzora" && !row.is_ai ? posterAvatars[id] : undefined,
  };
}

export async function listExperienceComments(postId: string): Promise<Comment[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("comments")
    .select(COMMENT_COLUMNS)
    .eq("parent_type", "experience-post")
    .eq("parent_id", postId)
    .order("created_at", { ascending: true });

  return nestComments((data ?? []) as CommentRow[]);
}
