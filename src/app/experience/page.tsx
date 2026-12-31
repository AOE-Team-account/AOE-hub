import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { listExperiencePosts } from "@/lib/data/experience";
import { getUserById } from "@/lib/data/users";
import type { User } from "@/lib/types";
import { ExperienceBoardClient } from "./ExperienceBoardClient";
import { VerifiedVoices } from "@/components/boards/VerifiedVoices";
import { getServerT } from "@/lib/i18n/server";
import { BoardPrimaryAction } from "@/components/boards/BoardPrimaryAction";
import { getCachedTranslations } from "@/lib/translate/content";
import { BoardTranslations } from "@/components/ui/BoardTranslations";
import { BoardHeading } from "@/components/boards/BoardHeading";

export function generateMetadata() {
  return boardMetadata("tabs.experience");
}

export default async function ExperienceBoardPage() {
  const posts = await listExperiencePosts();

  const authorIds = [...new Set(posts.map((p) => p.authorId))];
  const authorEntries = await Promise.all(authorIds.map(async (id) => [id, await getUserById(id)] as const));
  const authors: Record<string, User | undefined> = Object.fromEntries(authorEntries);

  const { t, lang } = await getServerT();
  const cached = await getCachedTranslations(lang, posts.flatMap((p) => [
    ...(p.title ? [{ type: "experience-post" as const, id: p.id, field: "title", text: p.title }] : []),
    { type: "experience-post" as const, id: p.id, field: "body", text: p.body },
  ])).catch(() => ({}));
  return (
    <>
      <div className="board-head">
        <BoardHeading labelKey="tabs.experience" initialText={t("tabs.experience")} />
        <BoardPrimaryAction board="experience" />
      </div>
      <VerifiedVoices board="post" />
      <BoardTranslations lang={lang} cached={cached}><ExperienceBoardClient posts={posts} authors={authors} /></BoardTranslations>
    </>
  );
}
