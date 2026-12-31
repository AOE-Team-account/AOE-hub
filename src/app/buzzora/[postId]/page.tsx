import { notFound } from "next/navigation";
import { after } from "next/server";
import { getViewerId } from "@/lib/auth/viewer";
import { pluralKey } from "@/lib/i18n/plural";
import { listExperienceComments } from "@/lib/data/experience";
import { loadExperiencePost, experiencePostMetadata } from "@/lib/seo/page-metadata-server";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";
import { userFromProfileRow, type ProfileRow, PUBLIC_PROFILE_COLUMNS } from "@/lib/profile";
import { getBadgeMap } from "@/lib/data/badges";
import type { User } from "@/lib/types";
import { BackLink } from "@/components/ui/BackLink";
import { LocalDate } from "@/components/ui/LocalDate";
import { Badge } from "@/components/ui/Badge";
import { Translated, TranslationNotice } from "@/components/ui/Translated";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { DetailActionBar } from "@/components/ui/DetailActionBar";
import { LikesCount } from "@/components/ui/LikeButton";
import { getUserLiked } from "@/lib/data/likes";
import { MediaFlowContent } from "@/components/ui/MediaGallery";
import { ScanWatcher } from "@/components/files/ScanWatcher";
import { hasPendingMedia } from "@/lib/data/media";
import { Discussion } from "@/components/discussion/Discussion";
import { NoticeBox } from "@/components/review/NoticeBox";
import { BuzzSources } from "@/components/buzzora/BuzzSources";
import { BuzzMove } from "@/components/buzzora/StaffTools";
import { getServerT } from "@/lib/i18n/server";
import { translateCountryTag } from "@/lib/i18n/country-names";
import { getCachedTranslations } from "@/lib/translate/content";
import { getNotices, flattenCommentIds } from "@/lib/data/notices";

export async function generateMetadata({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  return experiencePostMetadata(postId, "buzzora");
}

export default async function BuzzoraPostPage({ params }: { params: Promise<{ postId: string }> }) {
  const { lang, t } = await getServerT();
  const { postId } = await params;
  const post = await loadExperiencePost(postId);
  if (!post || post.board !== "buzzora") notFound();
  const comments = await listExperienceComments(post.id);

  const supabase = await createClient();
  // Reads the id from the signed session token on this server (no extra trip to the sign-in service).
  const viewerId = await getViewerId(supabase);
  const viewer = viewerId ? { id: viewerId } : null;
  if (viewer) after(() => createServiceRoleClient().rpc("record_view", { p_target_type: "experience-post", p_target_id: post.id, p_viewer_id: viewer.id }));

  const ids: string[] = [];
  for (const c of comments) { ids.push(c.authorId); for (const r of c.replies ?? []) ids.push(r.authorId); }
  const commentAuthorIds = [...new Set(ids)];
  const { data: authorRows } = commentAuthorIds.length ? await supabase.from("profiles").select(PUBLIC_PROFILE_COLUMNS).in("id", commentAuthorIds) : { data: [] as ProfileRow[] };
  const badgeMap = await getBadgeMap(supabase, commentAuthorIds);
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
    ]),
  ]);
  const trTitle = cachedTr[`experience-post:${post.id}:title`];
  const trBody = cachedTr[`experience-post:${post.id}:body`];
  const kindKey = post.buzzKind ? (`buzz.tab.${post.buzzKind}` as const) : null;

  return (
    <>
      <BackLink href="/buzzora" label={t("buzz.back")} />
      <NoticeBox notice={postNotices[post.id]} itemKey={`post:${post.id}`} />
      <div className="card">
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
          {!post.isAi && post.posterAvatar ? (
            <AuthorAvatar userId={post.posterAvatar.userId} name={post.posterAvatar.name} initials={post.posterAvatar.initials} avatarV={post.posterAvatar.avatarV} ringV={post.posterAvatar.avatarRingV} frame={post.posterAvatar.frame} size={28} />
          ) : (
            <AuthorAvatar logo name="AOEhub" size={28} />
          )}
          <span style={{ fontWeight: 500 }}>{!post.isAi && post.posterAvatar ? post.posterAvatar.name : "AOEhub"}</span>
          {kindKey && <Badge>{t(kindKey)}</Badge>}
          {post.country && <Badge variant="neutral">{translateCountryTag(post.country, lang)}</Badge>}
          <span className="tiny"><LocalDate iso={post.createdAt} /> · {t(pluralKey(post.views, "files.viewsOne", "files.views"), { n: post.views })} · <LikesCount targetType="experience-post" targetId={post.id} initialCount={post.likesCount ?? 0} /></span>
          <div className="detail-header-right">
            <TranslationNotice type="experience-post" id={post.id} field="body" text={post.body} secondaryField={post.title ? "title" : undefined} secondaryText={post.title ?? undefined} initialResult={trBody} secondaryInitialResult={trTitle} initialLang={lang} />
          </div>
        </div>
        {post.title && <Translated type="experience-post" id={post.id} field="title" text={post.title} className="title" style={{ margin: "0 0 6px" }} initialResult={trTitle} initialLang={lang} />}
        <ScanWatcher active={pendingMedia} />
        <MediaFlowContent media={post.media?.length ? post.media : post.imageId ? [{ id: post.imageId, kind: "image", placement: "center" }] : []}>
          <Translated type="experience-post" id={post.id} field="body" text={post.body} html={post.bodyHtml} className="muted" rich initialResult={trBody} initialLang={lang} />
        </MediaFlowContent>
        {post.sources && <BuzzSources sources={post.sources} />}
        <p className="tiny" style={{ margin: "6px 0 0" }}>{post.isAi ? t("buzz.aiLabel") : t("buzz.staffLabel")}</p>
      </div>
      <BuzzMove postId={post.id} kind={post.buzzKind} country={post.country} />
      <DetailActionBar targetType="experience-post" targetId={post.id} initialLikesCount={post.likesCount ?? 0} initialLiked={liked} />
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
