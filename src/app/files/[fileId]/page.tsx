import { DEFAULT_LICENCE, LICENCE_KEY, LICENCE_URL } from "@/lib/files/licences";
import { after } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { pluralKey } from "@/lib/i18n/plural";
import { isLinksOnlyPost } from "@/lib/files/link-posts";
import { notFound } from "next/navigation";
import { listFileComments, listFilePostUpdates } from "@/lib/data/files";
import { loadFilePost, filePostMetadata } from "@/lib/seo/page-metadata-server";
import { getUserById } from "@/lib/data/users";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { userFromProfileRow, publicDisplayName, type ProfileRow, PUBLIC_PROFILE_COLUMNS } from "@/lib/profile";
import { getBadgeMap } from "@/lib/data/badges";
import type { User } from "@/lib/types";
import { BackLink } from "@/components/ui/BackLink";
import { AuthorLink } from "@/components/ui/AuthorLink";
import { Translated, TranslationNotice } from "@/components/ui/Translated";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { DetailActionBar } from "@/components/ui/DetailActionBar";
import { LikesCount } from "@/components/ui/LikeButton";
import { getUserLiked } from "@/lib/data/likes";
import { ItemMenu } from "@/components/ui/ItemMenu";
import { Badge } from "@/components/ui/Badge";
import { MediaFlowContent } from "@/components/ui/MediaGallery";
import { GamePlayer } from "@/components/files/GamePlayer";
import { Discussion } from "@/components/discussion/Discussion";
import { NoticeBox } from "@/components/review/NoticeBox";
import { getServerT } from "@/lib/i18n/server";
import { getCachedTranslations } from "@/lib/translate/content";
import { getNotices, flattenCommentIds } from "@/lib/data/notices";
import { ScanWatcher } from "@/components/files/ScanWatcher";
import { hasPendingMedia } from "@/lib/data/media";
import { CONTACT_EMAIL } from "@/lib/site";
import { DownloadButton, RemixButton } from "@/components/files/FileDetailActions";
import { ReplaceFileButton } from "@/components/files/ReplaceFileModal";
import { LocalDate } from "@/components/ui/LocalDate";
import { FilePreview } from "@/components/files/FilePreview";
import { videoTypeFor } from "@/lib/video-type";
import { loginUrlWithReturn } from "@/lib/safe-return-path";
import { canPreview } from "@/lib/files/preview";
import { FileThumb } from "@/components/files/FileThumb";
import { isLinkOnly } from "@/lib/upload-rules";
import { YouTubePreview } from "@/components/files/YouTubePreview";
import { assetTypeName, sortAssetsForDisplay } from "@/lib/files/asset-display";

/** Host name of a stored link; never throws on an odd address (a crash here showed the error page). */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0];
  }
}

function collectAuthorIds(comments: Awaited<ReturnType<typeof listFileComments>>): string[] {
  const ids: string[] = [];
  for (const c of comments) {
    ids.push(c.authorId);
    for (const r of c.replies ?? []) ids.push(r.authorId);
  }
  return ids;
}

export async function generateMetadata({ params }: PageProps<"/files/[fileId]">) {
  const { fileId } = await params;
  return filePostMetadata(fileId);
}

export default async function FileDetailPage({ params }: PageProps<"/files/[fileId]">) {
  const { lang, t } = await getServerT();
  const { fileId } = await params;
  const found = await loadFilePost(fileId);
  if (!found) notFound();
  const file = { ...found, assets: found.assets ?? [], title: found.title ?? "", description: found.description ?? "", views: found.views ?? 0 };

  const [author, comments] = await Promise.all([
    getUserById(file.authorId),
    listFileComments(file.id),
  ]);

  const supabase = await createClient();
  // Reads the id from the signed session token on this server (no extra trip to the sign-in service).
  const viewerId = await getViewerId(supabase);
  const viewer = viewerId ? { id: viewerId } : null;
  if (viewer) {
    // Server-only function: the viewer id comes from the verified session above.
    try {
      after(() => createServiceRoleClient().rpc("record_view", { p_target_type: "file", p_target_id: file.id, p_viewer_id: viewer.id }));
    } catch (err) {
      console.error("record_view failed:", err instanceof Error ? err.message : err);
    }
  }

  const commentAuthorIds = [...new Set(collectAuthorIds(comments))];
  const [{ data: authorRows }, badgeMap] = await Promise.all([
    commentAuthorIds.length
      ? supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS).in("id", commentAuthorIds)
      : Promise.resolve({ data: [] as ProfileRow[] }),
    getBadgeMap(supabase, commentAuthorIds),
  ]);
  const authors: Record<string, User | undefined> = Object.fromEntries(
    (authorRows ?? []).map((row) => [row.id, userFromProfileRow(row as ProfileRow, [], undefined, badgeMap[row.id] ?? [])])
  );

  const [fileNotices, commentNotices, updates, liked, pendingMedia, cachedTr] = await Promise.all([
    getNotices(supabase, "file", [file.id]),
    getNotices(supabase, "comment", flattenCommentIds(comments)),
    listFilePostUpdates(file.id),
    getUserLiked("file", file.id),
    hasPendingMedia("file", file.id),
    getCachedTranslations(lang, [
      { type: "file" as const, id: file.id, field: "title", text: file.title },
      { type: "file" as const, id: file.id, field: "description", text: file.description },
    ]),
  ]);
  const trTitle = cachedTr[`file:${file.id}:title`];
  const trDesc = cachedTr[`file:${file.id}:description`];
  const isOwner = Boolean(viewer && viewer.id === file.authorId);
  const isGameOrApp = isLinkOnly(file.mediaType, file.section);
  // Show the files in a sensible order (1, 2, 3 ...), whatever order the database returned.
  file.assets = sortAssetsForDisplay(file.assets);

  return (
    <>
      <BackLink href="/files" label={t("file.back")} />
      <NoticeBox notice={fileNotices[file.id]} itemKey={`file:${file.id}`} />
      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        {(file.media?.length ?? 0) === 0 && (
          <div className="preview-img large">
            <FileThumb file={file} large />
          </div>
        )}
        <div style={{ padding: "1rem 1.1rem" }}>
          <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
            <Badge>{t(file.authorship === "original" ? "files.badge.original" : file.authorship === "remix" ? "files.badge.remix" : "files.badge.found")}</Badge>
            {file.madeWithAi && <Badge variant="neutral">{t("badge.madeWithAi")}</Badge>}
            <span className="tiny">{t("file.postedBy")}</span>
            {author && <AuthorAvatar userId={author.id} name={publicDisplayName(author)} initials={author.initials} avatarV={author.avatarV} ringV={author.avatarRingV} frame={author.frame} size={26} />}
            {author && <AuthorLink userId={author.id} name={publicDisplayName(author)} badges={author.badges} />}
            <div className="detail-header-right">
              <TranslationNotice type="file" id={file.id} field={file.description.trim() ? "description" : "title"} text={file.description.trim() ? file.description : file.title} secondaryField={file.description.trim() ? "title" : undefined} secondaryText={file.description.trim() ? file.title : undefined} initialResult={file.description.trim() ? trDesc : trTitle} secondaryInitialResult={file.description.trim() ? trTitle : undefined} initialLang={lang} />
              <ItemMenu kind="file" id={file.id} authorId={file.authorId} linksOnly={isLinksOnlyPost(file.assets)} />
            </div>
          </div>
          <Translated type="file" id={file.id} field="title" text={file.title} className="title" style={{ margin: "0 0 8px" }} initialResult={trTitle} initialLang={lang} />
          <MediaFlowContent media={file.media ?? []}>
            <Translated type="file" id={file.id} field="description" text={file.description} html={file.descriptionHtml} className="muted" rich initialResult={trDesc} initialLang={lang} />
          </MediaFlowContent>
          <div className="row tiny wrap" style={{ gap: 16, marginBottom: 6 }}>
            <LocalDate iso={file.createdAt} />
            <span>{t(pluralKey(file.views, "files.viewsOne", "files.views"), { n: file.views.toLocaleString() })}</span>
            <LikesCount targetType="file" targetId={file.id} initialCount={file.likesCount ?? 0} />
            {(() => {
              const lic = file.licence ?? DEFAULT_LICENCE;
              const url = LICENCE_URL[lic];
              const label = t("file.licenceIs", { licence: t(LICENCE_KEY[lic]) });
              return url
                ? <a href={url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-link)" }}>{label}</a>
                : <span>{label}</span>;
            })()}
          </div>
        </div>
      </div>

      <div className="card">
        <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t(isLinksOnlyPost(file.assets) ? "file.linksInPost" : "file.filesInPost")}</p>
        <p className="tiny" style={{ marginBottom: 10 }}>
          {t(isLinksOnlyPost(file.assets) ? "file.translatedNoteLink" : "file.translatedNote")}
        </p>
        <ScanWatcher active={pendingMedia || file.assets.some((a) => a.scanStatus === "uploading" || a.scanStatus === "pending")} problem={file.assets.some((a) => a.scanStatus === "flagged" || a.scanStatus === "error")} />
        {file.assets.some((a) => a.scanStatus === "uploading" || a.scanStatus === "pending") && (
          <p className="policy-note" style={{ marginBottom: 10 }}>{t("file.scanBanner")}</p>
        )}
        {file.assets.some((a) => a.scanStatus === "flagged") && (
          <p className="policy-note" style={{ marginBottom: 10 }}>{t("file.scanFlaggedBanner", { email: CONTACT_EMAIL ?? "" })}</p>
        )}
        {file.assets.some((a) => a.scanStatus === "error") && (
          <p className="policy-note" style={{ marginBottom: 10 }}>{t("file.scanErrorBanner", { email: CONTACT_EMAIL ?? "" })}</p>
        )}
        {file.assets.filter((a) => a.isGame && a.scanStatus === "clean").map((a) => (
          <GamePlayer key={a.id} assetId={a.id} />
        ))}
        {file.assets.some((a) => a.isGame && (a.scanStatus === "pending" || a.scanStatus === "uploading")) && <p className="tiny" style={{ marginBottom: 8 }}>{t("game.checking")}</p>}
        {file.assets.map((asset) =>
          asset.isLink && asset.linkUrl ? (
            <div key={asset.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
              <div className="row between wrap" style={{ gap: 8 }}>
                <div>
                  {/* A link with no name of its own is labelled with its website, so show that name only once. */}
                  {asset.label.trim().toLowerCase() !== hostOf(asset.linkUrl).toLowerCase() && (
                    <p style={{ fontWeight: 500, fontSize: 14, margin: 0 }}>{asset.label}</p>
                  )}
                  <p className="tiny" style={{ margin: 0 }}>
                    <Badge variant="neutral">{t("file.hostedOutside")}</Badge> {hostOf(asset.linkUrl)}
                  </p>
                </div>
                {(!asset.linkStatus || asset.linkStatus === "ok") && (
                  <a className="btn primary small" href={`/go/${asset.id}`} target="_blank" rel="noopener noreferrer nofollow">
                    {t("file.openLink")}
                  </a>
                )}
              </div>
              <p className="tiny" style={{ margin: "6px 0 0" }}>{t(asset.linkStatus === "pending" ? "file.linkPending" : asset.linkStatus === "hidden" ? "file.linkHidden" : isLinksOnlyPost(file.assets) ? "file.hostedOutsideNoteLink" : "file.hostedOutsideNote")}</p>
              {(!asset.linkStatus || asset.linkStatus === "ok") && <YouTubePreview url={asset.linkUrl} href={"/go/" + asset.id} />}
            </div>
          ) : (
            <div className="row between" key={asset.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
              <div>
                <p style={{ fontWeight: 500, fontSize: 14, margin: 0 }}>
                  {asset.label}
                  {assetTypeName(asset.label, asset.mimeType) && !asset.label.trim().toLowerCase().endsWith("." + assetTypeName(asset.label, asset.mimeType)!.toLowerCase()) && (
                    <span className="tiny" style={{ marginInlineStart: 6, opacity: 0.8 }}>.{assetTypeName(asset.label, asset.mimeType)!.toLowerCase()}</span>
                  )}
                </p>
                <p className="tiny">
                  {t(pluralKey(asset.downloads, "file.downloadsOne", "file.downloads"), { n: asset.downloads })}
                  {asset.scanStatus === "uploading" && t("file.uploadingNote")}
                  {asset.scanStatus === "pending" && t("file.pendingNote")}
                  {asset.scanStatus === "flagged" && t("file.flaggedNote")}
                  {asset.scanStatus === "error" && t("file.errorNote")}
                </p>
                {asset.scanStatus === "clean" && canPreview(asset.label, asset.mimeType) && <FilePreview assetId={asset.id} />}
                {asset.scanStatus === "clean" && (videoTypeFor(asset.label, asset.mimeType ?? "") || ["MP4", "M4V", "WEBM"].includes(assetTypeName(asset.label, asset.mimeType) ?? "")) && (
                  viewer ? (
                    <video
                      src={"/api/video/" + asset.id}
                      controls
                      preload="metadata"
                      playsInline
                      style={{ display: "block", width: "100%", maxWidth: 640, maxHeight: 360, marginTop: 8, borderRadius: 10, background: "#000" }}
                    />
                  ) : (
                    <p className="tiny" style={{ margin: "8px 0 0" }}>
                      <a href={loginUrlWithReturn("/files/" + encodeURIComponent(file.id))} style={{ color: "var(--accent-link)", textDecoration: "underline" }}>
                        {t("file.signInToWatchVideo")}
                      </a>
                    </p>
                  )
                )}
              </div>
              <div className="row wrap" style={{ gap: 6 }}>
                {isOwner && asset.scanStatus === "clean" && (
                  <ReplaceFileButton postId={file.id} assetId={asset.id} assetLabel={asset.label} isGameOrApp={isGameOrApp} linkOnlyPost={isLinksOnlyPost(file.assets)} />
                )}
                <DownloadButton assetId={asset.id} scanStatus={asset.scanStatus} />
              </div>
            </div>
          )
        )}
        <RemixButton />
      </div>

      {updates.length > 0 && (
        <div className="card">
          <p role="heading" aria-level={2} className="title" style={{ marginBottom: 8 }}>{t("file.updates.title")}</p>
          {updates.map((u) => (
            <div key={u.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
              <div className="row wrap" style={{ gap: 8, alignItems: "center", marginBottom: 4 }}>
                {u.version && <Badge>{u.version}</Badge>}
                <span className="tiny">
                  {u.updateDate ? u.updateDate : <LocalDate iso={u.createdAt} />}
                </span>
                {u.newFileName && <span className="tiny" style={{ opacity: 0.8 }}>{u.newFileName}</span>}
              </div>
              <p className="muted" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{u.note}</p>
            </div>
          ))}
        </div>
      )}

      <DetailActionBar targetType="file" targetId={file.id} authorId={file.authorId} initialLikesCount={file.likesCount ?? 0} initialLiked={liked} />

      <Discussion
        parentType="file"
        parentId={file.id}
        initialComments={comments}
        authors={authors}
        composeLabel={t("discussion.askQuestion")}
        postAuthorId={file.authorId}
        notices={commentNotices}
      />
    </>
  );
}
