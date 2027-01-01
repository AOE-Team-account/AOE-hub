import { NextResponse, type NextRequest } from "next/server";
import { EXPERIENCE_PAGE_SIZE, listExperiencePostsPage } from "@/lib/data/experience";
import { getUsersByIds } from "@/lib/data/users";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawOffset = Number(searchParams.get("offset") ?? "0");
  const rawLimit = Number(searchParams.get("limit") ?? String(EXPERIENCE_PAGE_SIZE));
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.min(10000, Math.floor(rawOffset)) : 0;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, Math.floor(rawLimit)) : EXPERIENCE_PAGE_SIZE;

  const { posts, hasMore } = await listExperiencePostsPage({ limit, offset });
  const authors = await getUsersByIds(posts.map((p) => p.authorId));
  return NextResponse.json(
    { posts, authors, hasMore },
    { headers: { "cache-control": "no-store" } }
  );
}
