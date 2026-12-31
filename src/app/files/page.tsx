import { boardMetadata } from "@/lib/seo/page-metadata-server";
export const dynamic = "force-dynamic";
import { listFilePosts } from "@/lib/data/files";
import { getUsersByIds } from "@/lib/data/users";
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
  // The list and the language don't depend on each other, so load them together.
  const [files, { t, lang }] = await Promise.all([listFilePosts(), getServerT()]);

  // One batched lookup for every author on the board (was two queries per author).
  const [authors, cached] = await Promise.all([
    getUsersByIds(files.map((f) => f.authorId)),
    getCachedTranslations(lang, files.flatMap((f) => [
    { type: "file" as const, id: f.id, field: "title", text: f.title },
    { type: "file" as const, id: f.id, field: "description", text: f.description },
  ])).catch(() => ({}))]);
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
