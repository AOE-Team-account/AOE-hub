import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { pluralKey } from "@/lib/i18n/plural";
import { stripLeadingLinkLabel } from "@/lib/text/preview";
import { getCachedTranslations } from "@/lib/translate/content";
import { listExperienceComments } from "@/lib/data/experience";
import { loadExperiencePost, experiencePostMetadata } from "@/lib/seo/page-metadata-server";
import { getUserById } from "@/lib/data/users";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { userFromProfileRow, publicDisplayName, type ProfileRow, PUBLIC_PROFILE_COLUMNS } from "@/lib/profile";
import { getBadgeMap } from "@/lib/data/badges";
import type { User } from "@/lib/types";
import { BackLink } from "@/components/ui/BackLink";
import { LocalDate } from "@/components/ui/LocalDate";
import { AuthorLink } from "@/components/ui/AuthorLink";
import { Badge } from "@/components/ui/Badge";
import { Translated, TranslationNotice } from "@/components/ui/Translated";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { DetailActionBar } from "@/components/ui/DetailActionBar";
import { LikesCount } from "@/components/ui/LikeButton";
import { getUserLiked } from "@/lib/data/likes";
import { MediaFlowContent } from "@/components/ui/MediaGallery";
import { JustPostedPreviews } from "@/components/ui/JustPostedPreviews";
import { ScanWatcher } from "@/components/files/ScanWatcher";
import { hasPendingMedia } from "@/lib/data/media";
import { ItemMenu } from "@/components/ui/ItemMenu";
import { VideoLink } from "@/components/video/VideoLink";
import { Discussion } from "@/components/discussion/Discussion";
import { NoticeBox } from "@/components/review/NoticeBox";
import { getServerT } from "@/lib/i18n/server";
import { getNotices, flattenCommentIds } from "@/lib/data/notices";

function collectAuthorIds(comments: Awaited<ReturnType<typeof listExperienceComments>>): string[] {
  const ids: string[] = [];
  for (const c of comments) {
    ids.push(c.authorId);
    for (const r of c.replies ?? []) ids.push(r.authorId);
  }
  return ids;
}

export async function generateMetadata({ params }: PageProps<"/experience/[postId]">) {
  const { postId } = await params;
  return experiencePostMetadata(postId, "experience");
}

export default async function ExperiencePostPage({ params }: PageProps<"/experience/[postId]">) {
  const { lang, t } = await getServerT();
  const { postId } = await params;
  const post = await loadExperiencePost(postId);
  if (!post) notFound();
  if (post.board === "buzzora") redirect(`/buzzora/${post.id}`);

  const [author, comments] = await Promise.all([
    getUserById(post.authorId),
    listExperienceComments(post.id),
  ]);

  const supabase = await createClient();
  // Reads the id from the signed session token on this server (no extra trip to the sign-in service).
  const viewerId = await getViewerId(supabase);
  const viewer = viewerId ? { id: viewerId } : null;
  if (viewer) {
    // Server-only function: the viewer id comes from the verified session above.
    after(() => createServiceRoleClient().rpc("record_view", { p_target_type: "experience-post", p_target_id: post.id, p_viewer_id: viewer.id }));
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

  const [postNotices, commentNotices, liked, pendingMedia, cachedTr] = await Promise.all([
    getNotices(supabase, "post", [post.id]),
    getNotices(supabase, "comment", flattenCommentIds(comments)),
    getUserLiked("experience-post", post.id),
    hasPendingMedia("experience", post.id),
    getCachedTranslations(lang, [
      ...(post.title ? [{ type: "experience-post" as const, id: post.id, field: "title", text: post.title }] : []),
      { type: "experience-post" as const, id: post.id, field: "body", text: post.body },
      ...(post.customKind ? [{ type: "experience-post" as const, id: post.id, field: "custom_kind", text: post.customKind }] : []),
    ]),
  ]);
  const trTitle = cachedTr[`experience-post:${post.id}:title`];
  const trBody = cachedTr[`experience-post:${post.id}:body`];
  const trCustomKind = cachedTr[`experience-post:${post.id}:custom_kind`];

  return (
    <>
      <BackLink href="/experience" label={t("exp.back")} />
      <NoticeBox notice={postNotices[post.id]} itemKey={`post:${post.id}`} />
      <div className="card">
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
          {/* Hub announcements read as coming from AOEhub, never from a person. */}
          {post.isAnnouncement || post.linkUrl ? (
            <><AuthorAvatar logo name="AOEhub" size={28} /><span style={{ fontWeight: 500 }}>AOEhub</span></>
          ) : author && (
            <><AuthorAvatar userId={author.id} name={publicDisplayName(author)} initials={author.initials} avatarV={author.avatarV} ringV={author.avatarRingV} frame={author.frame} size={28} /><AuthorLink userId={author.id} name={publicDisplayName(author)} badges={author.badges} /></>
          )}
          <span className="tiny">
            <LocalDate iso={post.createdAt} /> · {t(pluralKey(post.views, "files.viewsOne", "files.views"), { n: post.views })} · <LikesCount targetType="experience-post" targetId={post.id} initialCount={post.likesCount ?? 0} />
          </span>
          {!post.isAnnouncement && post.category === "custom" && post.customKind && <Badge><Translated type="experience-post" id={post.id} field="custom_kind" text={post.customKind} as="span" initialResult={trCustomKind} initialLang={lang} /></Badge>}
          {post.madeWithAi && <Badge variant="neutral">{t("badge.madeWithAi")}</Badge>}
          <div className="detail-header-right">
            <TranslationNotice type="experience-post" id={post.id} field="body" text={stripLeadingLinkLabel(post.body)} secondaryField={post.title ? "title" : undefined} secondaryText={post.title ?? undefined} initialResult={trBody} secondaryInitialResult={trTitle} initialLang={lang} />
            {!post.isAnnouncement && !post.linkUrl && <ItemMenu kind="post" id={post.id} authorId={post.authorId} />}
          </div>
        </div>
        {post.title && <Translated type="experience-post" id={post.id} field="title" text={post.title} className="title" style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 700 }} initialResult={trTitle} initialLang={lang} />}
        <ScanWatcher active={pendingMedia} />
        {/* The author sees their own just-posted pictures while the virus check runs (local copies only). */}
        {viewer?.id === post.authorId && (
          <JustPostedPreviews postId={post.id} pending={pendingMedia} hasMedia={Boolean(post.media?.length)} />
        )}
        <MediaFlowContent media={post.media?.length ? post.media : post.imageId ? [{ id: post.imageId, kind: "image", placement: "center" }] : []}>
          <Translated type="experience-post" id={post.id} field="body" text={stripLeadingLinkLabel(post.body)} html={post.bodyHtml ? stripLeadingLinkLabel(post.bodyHtml) : post.bodyHtml} className="muted" rich initialResult={trBody} initialLang={lang} />
        </MediaFlowContent>
        {post.linkUrl && post.linkPlatform && <VideoLink url={post.linkUrl} platform={post.linkPlatform} aiPicked={!!post.isAi} />}
      </div>

      <DetailActionBar targetType="experience-post" targetId={post.id} authorId={post.isAnnouncement || post.linkUrl ? undefined : post.authorId} initialLikesCount={post.likesCount ?? 0} initialLiked={liked} />

      <Discussion
        parentType="experience-post"
        parentId={post.id}
        initialComments={comments}
        authors={authors}
        composeLabel={t("discussion.addComment")}
        postAuthorId={post.authorId}
        notices={commentNotices}
      />
    </>
  );
}
