import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { listFilePosts } from "@/lib/data/files";
import { getUserById } from "@/lib/data/users";
import type { User } from "@/lib/types";
import { FileBoardClient } from "./FileBoardClient";
import { VerifiedVoices } from "@/components/boards/VerifiedVoices";
import { getServerT } from "@/lib/i18n/server";
import { BoardPrimaryAction } from "@/components/boards/BoardPrimaryAction";
import { getCachedTranslations } from "@/lib/translate/content";
import { BoardTranslations } from "@/components/ui/BoardTranslations";
import { BoardHeading } from "@/components/boards/BoardHeading";

export function generateMetadata() {
  return boardMetadata("tabs.files");
}

export default async function FileBoardPage() {
  const files = await listFilePosts();

  const authorIds = [...new Set(files.map((f) => f.authorId))];
  const authorEntries = await Promise.all(authorIds.map(async (id) => [id, await getUserById(id)] as const));
  const authors: Record<string, User | undefined> = Object.fromEntries(authorEntries);

  const { t, lang } = await getServerT();
  const cached = await getCachedTranslations(lang, files.flatMap((f) => [
    { type: "file" as const, id: f.id, field: "title", text: f.title },
    { type: "file" as const, id: f.id, field: "description", text: f.description },
  ])).catch(() => ({}));
  return (
    <>
      <div className="board-head">
        <BoardHeading labelKey="tabs.files" initialText={t("tabs.files")} />
        <BoardPrimaryAction board="files" />
      </div>
      <VerifiedVoices board="file" />
      <BoardTranslations lang={lang} cached={cached}><FileBoardClient files={files} authors={authors} /></BoardTranslations>
    </>
  );
}
