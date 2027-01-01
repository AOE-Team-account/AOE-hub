import { NextResponse, type NextRequest } from "next/server";
import { EXPERIENCE_PAGE_SIZE, listExperiencePostsPage, parseExcludedIds } from "@/lib/data/experience";
import { getUsersByIds } from "@/lib/data/users";
import { shownPinnedPostIds } from "@/lib/data/pinned";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawOffset = Number(searchParams.get("offset") ?? "0");
  const rawLimit = Number(searchParams.get("limit") ?? String(EXPERIENCE_PAGE_SIZE));
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(10000, Math.floor(rawOffset)) : 0;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, Math.floor(rawLimit)) : EXPERIENCE_PAGE_SIZE;

  // Keep the same exclusions as the first page, even if the pinned box rotates meanwhile.
  const rawExclude = searchParams.get("exclude");
  const excludeIds = rawExclude === null ? await shownPinnedPostIds() : parseExcludedIds(rawExclude);
  if (excludeIds === null) return NextResponse.json({ error: "Invalid excluded posts" }, { status: 400, headers: { "cache-control": "no-store" } });
  const { posts, hasMore } = await listExperiencePostsPage({ limit, offset, excludeIds });
  const authors = await getUsersByIds(posts.map((p) => p.authorId));
  return NextResponse.json(
    { posts, authors, hasMore },
    { headers: { "cache-control": "no-store" } }
  );
}
