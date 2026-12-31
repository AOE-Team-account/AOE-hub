"use client";

import { Suspense, useMemo, useState } from "react";
import { pluralKey } from "@/lib/i18n/plural";
import { useSearchParams } from "next/navigation";
import { ChipRow } from "@/components/ui/ChipRow";
import { AuthorLink } from "@/components/ui/AuthorLink";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { publicDisplayName } from "@/lib/profile";
import { DeletedNotice } from "@/components/ui/DeletedNotice";
import { ItemMenu } from "@/components/ui/ItemMenu";
import { ClickableCard } from "@/components/ui/ClickableCard";
import { Badge } from "@/components/ui/Badge";
import { FileThumb } from "@/components/files/FileThumb";
import { isLinksOnlyPost } from "@/lib/files/link-posts";
import { FILE_BOARD_SECTION_OPTION_KEYS, matchesFileBoardFilter, type FileBoardFilter } from "@/lib/files/board-filter";
import { BoardTranslated as Translated } from "@/components/ui/BoardTranslations";
import { cardParts } from "@/lib/text/preview";
import { useLanguage } from "@/contexts/LanguageContext";
import type { FilePost, User } from "@/lib/types";

export function FileBoardClient({ files, authors }: { files: FilePost[]; authors: Record<string, User | undefined> }) {
  return (
    <Suspense fallback={null}>
      <FileBoardContent files={files} authors={authors} />
    </Suspense>
  );
}

function FileBoardContent({ files, authors }: { files: FilePost[]; authors: Record<string, User | undefined> }) {
  const { t } = useLanguage();
  const sectionOptions = FILE_BOARD_SECTION_OPTION_KEYS.map((o) => ({ value: o.value, label: t(o.key) }));
  const searchParams = useSearchParams();
  const query = searchParams.get("q") ?? "";
  const [section, setSection] = useState<FileBoardFilter>("all");
  const [sortBy, setSortBy] = useState<"relevant" | "newest" | "discussed">("relevant");

  const filtered = useMemo(() => {
    const matching = files.filter((f) => matchesFileBoardFilter(f, section, query));
    const list = matching.length > 0 ? matching : (sortBy === "relevant" && !query && section === "all" ? files : []);
    if (sortBy === "newest") {
      return [...list].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    if (sortBy === "discussed") {
      return [...list].sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
    }
    if (query) return list;
    const answerer = (f: FilePost) => authors[f.authorId]?.badges.includes("answerer") ?? false;
    const prioritized = [...list.filter(answerer), ...list.filter((f) => !answerer(f))];
    return prioritized.length > 0 ? prioritized : list;
  }, [files, section, query, sortBy, authors]);

  return (
    <>
      <DeletedNotice />
      {!query && (
        <div className="start-here">
          <div>
            <p role="heading" aria-level={2} className="title" style={{ margin: "0 0 2px", fontSize: 14.5 }}>{t("files.startHere")}</p>
            <p className="tiny">{t("files.startHereBody")}</p>
          </div>
          <button className="btn">{t("files.browse")}</button>
        </div>
      )}

      <ChipRow options={sectionOptions} value={section} onChange={setSection} />

      <div className="row between" style={{ marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
        <p role="heading" aria-level={2} className="title" style={{ margin: 0, whiteSpace: "nowrap" }}>{query ? t("files.resultsFor", { query }) : t("files.recommended")}</p>
        <select style={{ width: "auto" }} value={sortBy} onChange={(e) => setSortBy(e.target.value as "relevant" | "newest" | "discussed")} aria-label={t("sort.label")}>
          <option value="relevant">{t("files.sort.relevant")}</option>
          <option value="newest">{t("files.sort.newest")}</option>
          <option value="discussed">{t("files.sort.discussed")}</option>
        </select>
      </div>

      <div className="board-grid">
      {filtered.map((file) => {
        const author = authors[file.authorId];
        return (
          <ClickableCard key={file.id} href={`/files/${file.id}`} label={file.title || undefined} className="file-card board-card">
            <div className="preview-img" style={{ overflow: "hidden" }}>
              <FileThumb file={file} />
            </div>
            <div className="body card-col">
              <div className="row between card-title-row">
                <Translated type="file" id={file.id} field="title" text={file.title} previewWords={40} className="title card-title" style={{ margin: 0 }} />
                <span className="row" style={{ gap: 4 }}>
                  {file.assets.some((a) => a.isGame && a.scanStatus === "clean") && <Badge variant="neutral">{t("game.playable")}</Badge>}
                  {file.madeWithAi && <Badge variant="neutral">{t("badge.madeWithAi")}</Badge>}
                  <Badge>{t(file.authorship === "original" ? "files.badge.original" : file.authorship === "remix" ? "files.badge.remix" : "files.badge.found")}</Badge>
                </span>
              </div>
              <Translated type="file" id={file.id} field="description" text={cardParts(file.title, file.description).preview || " "} className="muted card-body" previewWords={40} />
              <div className="row tiny wrap card-foot" style={{ gap: 8 }}>
                {author && <AuthorAvatar userId={author.id} name={publicDisplayName(author)} initials={author.initials} avatarV={author.avatarV} ringV={author.avatarRingV} frame={author.frame} size={24} />}
                {author && <AuthorLink userId={author.id} name={publicDisplayName(author)} badges={author.badges} />}
                <span>{t(pluralKey(file.views, "files.viewsOne", "files.views"), { n: file.views.toLocaleString() })}</span>
                <span>{t("like.count", { n: (file.likesCount ?? 0).toLocaleString() })}</span>
                <ItemMenu kind="file" id={file.id} authorId={file.authorId} linksOnly={isLinksOnlyPost(file.assets)} />
              </div>
            </div>
          </ClickableCard>
        );
      })}
      </div>

      {filtered.length === 0 && <p className="muted">{t("files.none")}</p>}
    </>
  );
}
