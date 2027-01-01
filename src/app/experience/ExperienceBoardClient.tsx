"use client";

import { viewsRepliesKey } from "@/lib/i18n/plural";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ChipRow } from "@/components/ui/ChipRow";
import { AuthorLink } from "@/components/ui/AuthorLink";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { publicDisplayName } from "@/lib/profile";
import { ItemMenu } from "@/components/ui/ItemMenu";
import { Translated } from "@/components/ui/Translated";
import { CardPreview } from "@/components/ui/CardPreview";
import { cardParts, previewText } from "@/lib/text/preview";
import { DeletedNotice } from "@/components/ui/DeletedNotice";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { ClickableCard } from "@/components/ui/ClickableCard";
import { useLanguage } from "@/contexts/LanguageContext";
import { VideoLink } from "@/components/video/VideoLink";
import { VideoLinkTool } from "@/components/buzzora/StaffTools";
import type { UiKey } from "@/lib/i18n/strings";
import type { ExperienceCategory, ExperiencePost, User } from "@/lib/types";

const CATEGORY_OPTION_KEYS: { value: ExperienceCategory | "all"; key: UiKey }[] = [
  { value: "all", key: "exp.cat.all" },
  { value: "question", key: "exp.cat.question" },
  { value: "philosophy", key: "exp.cat.philosophy" },
  { value: "starting-out", key: "exp.cat.startingOut" },
  { value: "milestones", key: "exp.cat.milestones" },
  { value: "struggles", key: "exp.cat.struggles" },
  { value: "curriculum-reviews", key: "exp.cat.curriculumReviews" },
  { value: "reflections", key: "exp.cat.reflections" },
  { value: "videos", key: "exp.cat.videos" },
  { value: "custom", key: "exp.cat.other" },
];

// Mirrors the Situation type in src/app/onboarding/page.tsx — kept as a
// plain string union here (rather than a shared import) since this is the
// one place outside onboarding that needs it, and duplicating a 5-value
// union is cheaper than adding a shared types module for it.
type WelcomeSituation = "homeschooling" | "in-school" | "unschooling" | "want-to-know-more" | "new-way-of-learning" | "other";
const WELCOME_SITUATIONS: WelcomeSituation[] = ["homeschooling", "in-school", "unschooling", "want-to-know-more", "new-way-of-learning", "other"];
function isWelcomeSituation(v: string | null): v is WelcomeSituation {
  return !!v && (WELCOME_SITUATIONS as string[]).includes(v);
}

// Three welcome cards, worded by the team. Homeschooling and unschooling
// families share one card; the two "just looking" answers share another.
const WELCOME_KEYS: Record<WelcomeSituation, UiKey> = {
  "want-to-know-more": "welcome.exploring.body",
  "new-way-of-learning": "welcome.exploring.body",
  "in-school": "welcome.inSchool.body",
  homeschooling: "welcome.homeschooling.body",
  unschooling: "welcome.homeschooling.body",
  other: "welcome.exploring.body",
};

const CATEGORY_LABEL_KEYS: Record<ExperienceCategory, UiKey> = {
  question: "exp.cat.question",
  philosophy: "exp.cat.philosophy",
  "starting-out": "exp.cat.startingOut",
  milestones: "exp.cat.milestones",
  struggles: "exp.cat.struggles",
  "curriculum-reviews": "exp.cat.curriculumReviews",
  reflections: "exp.cat.reflections",
  "just-sharing": "exp.cat.justSharing",
  videos: "exp.cat.videos",
  custom: "exp.cat.custom",
};

export function ExperienceBoardClient({
  posts,
  authors,
  initialHasMore = false,
  pinnedIds = [],
}: {
  posts: ExperiencePost[];
  authors: Record<string, User | undefined>;
  initialHasMore?: boolean;
  pinnedIds?: string[];
}) {
  const { t } = useLanguage();
  const categoryOptions = CATEGORY_OPTION_KEYS.map((o) => ({ value: o.value, label: t(o.key) }));
  const [filter, setFilter] = useState<ExperienceCategory | "all">("all");
  // Every new member gets a welcome card, tuned to their onboarding Q1
  // answer (see src/app/onboarding/page.tsx) — someone already
  // homeschooling/unschooling is new to the HUB, not the idea, so their
  // card is about sharing experience, not "here's what this is."
  const [welcomeSituation, setWelcomeSituation] = useState<WelcomeSituation | null>(null);
  const [extraPosts, setExtraPosts] = useState<ExperiencePost[]>([]);
  const [extraAuthors, setExtraAuthors] = useState<Record<string, User | undefined>>({});
  const [moreLeft, setMoreLeft] = useState<boolean | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadedItems = extraPosts.length === 0 ? posts : [...posts, ...extraPosts.filter((p) => !posts.some((b) => b.id === p.id))];
  const items = pinnedIds.length ? loadedItems.filter((p) => !pinnedIds.includes(p.id)) : loadedItems;
  const authorMap = extraPosts.length === 0 ? authors : { ...authors, ...extraAuthors };
  const hasMore = moreLeft ?? initialHasMore;

  async function loadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const r = await fetch(`/api/experience/list?offset=${loadedItems.length}&limit=20&exclude=${encodeURIComponent(pinnedIds.join(","))}`, { cache: "no-store" });
      const d = r.ok ? (await r.json()) as { posts?: ExperiencePost[]; authors?: Record<string, User | undefined>; hasMore?: boolean } : null;
      if (d?.posts) {
        setExtraPosts((cur) => {
          const seen = new Set([...pinnedIds, ...posts.map((p) => p.id), ...cur.map((p) => p.id)]);
          return [...cur, ...d.posts!.filter((p) => !seen.has(p.id))];
        });
        if (d.authors) setExtraAuthors((cur) => ({ ...cur, ...d.authors }));
        setMoreLeft(Boolean(d.hasMore));
      }
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    const situation = window.localStorage.getItem("aoehub.welcomeSituation");
    if (isWelcomeSituation(situation)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWelcomeSituation(situation);
    }
    if (situation) window.localStorage.removeItem("aoehub.welcomeSituation");
  }, []);

  const pinned = items.find((p) => p.isAnnouncement);
  const isAnswerer = (authorId: string) => authorMap[authorId]?.badges.includes("answerer") ?? false;
  // Answerers' posts are pinned to the top of the board (newest first within
  // each group). Posts arrive newest first, so a stable split keeps that order.
  const matching = items.filter((p) => !p.isAnnouncement && (filter === "all" || p.category === filter));
  const feed = [...matching.filter((p) => isAnswerer(p.authorId)), ...matching.filter((p) => !isAnswerer(p.authorId))];

  return (
    <>
      <DeletedNotice />
      {pinned && (
        <div className="pin">
          <div className="row" style={{ gap: 6, marginBottom: 6 }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 17v5M8 3h8l-1 6 3 3H6l3-3z" />
            </svg>
            <span style={{ fontSize: 12, fontWeight: 500 }}>{t("exp.pinnedAnnouncement")}</span>
            <Badge>AOEhub</Badge>
          </div>
          <Link href={`/experience/${pinned.id}`} style={{ display: "block", color: "inherit", textDecoration: "none" }}>
            <CardPreview type="experience-post" id={pinned.id} title={pinned.title} body={pinned.body} words={25} titleStyle={{ fontSize: 18 }} bodyClass="muted card-body pinned-body" reserve={false} />
          </Link>
        </div>
      )}

      {welcomeSituation && (
        <Card style={{ background: "var(--pin-bg)", borderColor: "var(--pin-border)" }}>
          <p className="muted" style={{ margin: 0 }}>{t(WELCOME_KEYS[welcomeSituation])}</p>
        </Card>
      )}

      <ChipRow options={categoryOptions} value={filter} onChange={setFilter} />
      {(filter === "videos" || filter === "all") && <VideoLinkTool />}

      {feed.length === 0 && (
        <p className="muted">
          {t("exp.empty")}
        </p>
      )}

      <div className="board-grid">
      {feed.map((post) => {
        const author = authorMap[post.authorId];
        return (
          <ClickableCard key={post.id} href={`/experience/${post.id}`} label={cardParts(post.title, post.body).title || previewText(post.body, 8) || undefined} className="board-card">
            <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
              {post.isAnnouncement || post.linkUrl ? (
                <><AuthorAvatar logo name="AOEhub" /><span style={{ fontWeight: 500, fontSize: 13 }}>AOEhub</span></>
              ) : author && (
                <><AuthorAvatar userId={author.id} name={publicDisplayName(author)} initials={author.initials} avatarV={author.avatarV} ringV={author.avatarRingV} frame={author.frame} /><AuthorLink userId={author.id} name={publicDisplayName(author)} badges={author.badges} /></>
              )}
              {post.isAnnouncement ? <Badge>{t("exp.fromAoehub")}</Badge> : post.category === "custom" && post.customKind ? <Badge><Translated type="experience-post" id={post.id} field="custom_kind" text={post.customKind} as="span" /></Badge> : post.category && <Badge>{t(CATEGORY_LABEL_KEYS[post.category])}</Badge>}
              {isAnswerer(post.authorId) && <Badge variant="neutral">{t("exp.pinned")}</Badge>}
              {post.madeWithAi && <Badge variant="neutral">{t("badge.madeWithAi")}</Badge>}
              <span className="tiny">{timeAgo(post.createdAt, t)}</span>
              {!post.isAnnouncement && !post.linkUrl && <ItemMenu kind="post" id={post.id} authorId={post.authorId} />}
            </div>
            <CardPreview type="experience-post" id={post.id} title={post.title} body={post.body} words={40} />
            {post.imageId && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/media/${post.imageId}`} alt="" loading="lazy" className="card-image" style={{ width: "100%", height: 180, objectFit: "cover", borderRadius: 10, margin: "4px 0 8px", display: "block" }} />
            )}
            {post.linkUrl && post.linkPlatform && <VideoLink url={post.linkUrl} platform={post.linkPlatform} aiPicked={!!post.isAi} />}
            <p className="tiny card-foot">{t(viewsRepliesKey(post.views, post.replyCount), { views: post.views, replies: post.replyCount })} · {t("like.count", { n: (post.likesCount ?? 0).toLocaleString() })}</p>
          </ClickableCard>
        );
      })}
      </div>
      {hasMore && (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 18 }}>
          <button type="button" className="btn" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? t("common.loading") : t("discussion.showMore")}
          </button>
        </div>
      )}
      {moreLeft === false && (
        <p className="muted tiny" role="status" style={{ textAlign: "center", margin: "18px 0 0" }}>
          {t("exp.endOfFeed")}
        </p>
      )}
    </>
  );
}

function timeAgo(iso: string, t: (key: UiKey, params?: Record<string, string | number>) => string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
  if (days <= 0) return t("time.today");
  if (days === 1) return t("time.dayAgo");
  if (days < 14) return t("time.daysAgo", { n: days });
  const weeks = Math.floor(days / 7);
  return weeks === 1 ? t("time.weekAgo") : t("time.weeksAgo", { n: weeks });
}
