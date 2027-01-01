import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { EXPERIENCE_PAGE_SIZE, listExperiencePostsPage } from "@/lib/data/experience";
import { getUsersByIds } from "@/lib/data/users";
import { ExperienceBoardClient } from "./ExperienceBoardClient";
import { VerifiedVoices } from "@/components/boards/VerifiedVoices";
import { shownPinnedPostIds } from "@/lib/data/pinned";
import { getServerT } from "@/lib/i18n/server";
import { BoardPrimaryAction } from "@/components/boards/BoardPrimaryAction";
import { getCachedTranslations } from "@/lib/translate/content";
import { BoardTranslations } from "@/components/ui/BoardTranslations";
import { BoardHeading } from "@/components/boards/BoardHeading";

export function generateMetadata() {
  return boardMetadata("tabs.experience");
}

export default async function ExperienceBoardPage() {
  const pinnedIdsPromise = shownPinnedPostIds();
  // The list and the language don't depend on each other, so load them together.
  const [pinnedIds, { posts, hasMore }, { t, lang }] = await Promise.all([
    pinnedIdsPromise,
    pinnedIdsPromise.then((excludeIds) => listExperiencePostsPage({ limit: EXPERIENCE_PAGE_SIZE, offset: 0, excludeIds })),
    getServerT(),
  ]);

  // One batched lookup for every author on the board (was two queries per author).
  const [authors, cached] = await Promise.all([
    getUsersByIds(posts.map((p) => p.authorId)),
    getCachedTranslations(lang, posts.flatMap((p) => [
    ...(p.title ? [{ type: "experience-post" as const, id: p.id, field: "title", text: p.title }] : []),
    { type: "experience-post" as const, id: p.id, field: "body", text: p.body },
  ])).catch(() => ({}))]);
  return (
    <>
      <div className="board-head">
        <BoardHeading labelKey="tabs.experience" initialText={t("tabs.experience")} />
        <BoardPrimaryAction board="experience" />
      </div>
      <VerifiedVoices board="post" />
      <BoardTranslations lang={lang} cached={cached}><ExperienceBoardClient posts={posts} authors={authors} initialHasMore={hasMore} pinnedIds={pinnedIds} /></BoardTranslations>
    </>
  );
}
