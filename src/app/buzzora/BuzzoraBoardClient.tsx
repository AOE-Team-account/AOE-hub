"use client";

import { viewsRepliesKey } from "@/lib/i18n/plural";
import { useMemo, useState } from "react";
import { ChipRow } from "@/components/ui/ChipRow";
import { CardPreview } from "@/components/ui/CardPreview";
import { cardParts, previewText } from "@/lib/text/preview";
import { Badge } from "@/components/ui/Badge";
import { ClickableCard } from "@/components/ui/ClickableCard";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { BuzzSources } from "@/components/buzzora/BuzzSources";
import { BuzzComposer } from "@/components/buzzora/StaffTools";
import { BoardPrimaryAction } from "@/components/boards/BoardPrimaryAction";
import { useLanguage } from "@/contexts/LanguageContext";
import { translateCountryTag } from "@/lib/i18n/country-names";
import type { UiKey } from "@/lib/i18n/strings";
import type { BuzzKind, ExperiencePost } from "@/lib/types";

const TAB_KEYS: Record<BuzzKind, UiKey> = { news: "buzz.tab.news", law: "buzz.tab.law", regulation: "buzz.tab.regulation" };

export function BuzzoraBoardClient({ posts }: { posts: ExperiencePost[] }) {
  const { t, lang } = useLanguage();
  const [tab, setTab] = useState<BuzzKind | "all">("all");
  const [country, setCountry] = useState("");

  const countries = useMemo(() => [...new Set(posts.map((p) => p.country).filter((c): c is string => !!c))].sort((a, b) => translateCountryTag(a, lang).localeCompare(translateCountryTag(b, lang), lang)), [posts, lang]);
  const shown = posts.filter((p) => (tab === "all" || p.buzzKind === tab) && (!country || p.country === country));
  const tabOptions = [
    { value: "all" as const, label: t("exp.cat.all") },
    ...(["news", "law", "regulation"] as BuzzKind[]).map((k) => ({ value: k, label: t(TAB_KEYS[k]) })),
  ];

  return (
    <>
      <div className="board-head">
        <h1 className="board-title">{t("tabs.buzzora")}</h1>
        <BoardPrimaryAction board="buzzora" />
      </div>
      <p className="muted" style={{ marginTop: 0 }}>{t("buzz.intro")}</p>
      <BuzzComposer />
      <ChipRow options={tabOptions} value={tab} onChange={setTab} />
      {countries.length > 0 && (
        <div style={{ margin: "0 0 10px" }}>
          <select aria-label={t("buzz.country.label")} value={country} onChange={(e) => setCountry(e.target.value)} style={{ width: "auto", maxWidth: "100%" }}>
            <option value="">{t("buzz.country.all")}</option>
            {countries.map((c) => <option key={c} value={c}>{translateCountryTag(c, lang)}</option>)}
          </select>
        </div>
      )}

      {shown.length === 0 && <p className="muted">{t("buzz.empty")}</p>}

      <div className="board-grid">
      {shown.map((post) => (
        <ClickableCard key={post.id} href={`/buzzora/${post.id}`} label={cardParts(post.title, post.body).title || previewText(post.body, 8) || undefined} className="board-card">
          <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
            {!post.isAi && post.posterAvatar ? (
              <AuthorAvatar userId={post.posterAvatar.userId} name={post.posterAvatar.name} initials={post.posterAvatar.initials} avatarV={post.posterAvatar.avatarV} ringV={post.posterAvatar.avatarRingV} frame={post.posterAvatar.frame} />
            ) : (
              <AuthorAvatar logo name="AOEhub" />
            )}
            <span style={{ fontWeight: 500, fontSize: 13 }}>{!post.isAi && post.posterAvatar ? post.posterAvatar.name : "AOEhub"}</span>
            {post.buzzKind && <Badge>{t(TAB_KEYS[post.buzzKind])}</Badge>}
            {post.country && <Badge variant="neutral">{translateCountryTag(post.country, lang)}</Badge>}
            <span className="tiny">{new Date(post.createdAt).toLocaleDateString(lang)}</span>
          </div>
          <CardPreview type="experience-post" id={post.id} title={post.title} body={post.body} words={40} />
          <div className="card-foot">
            {post.sources ? <BuzzSources sources={post.sources} /> : <div className="buzz-sources buzz-sources-empty" aria-hidden="true" />}
            <p className="tiny" style={{ margin: "2px 0" }}>{post.isAi ? t("buzz.aiLabel") : t("buzz.staffLabel")}</p>
            <p className="tiny">{t(viewsRepliesKey(post.views, post.replyCount), { views: post.views, replies: post.replyCount })} · {t("like.count", { n: (post.likesCount ?? 0).toLocaleString() })}</p>
          </div>
        </ClickableCard>
      ))}
      </div>
    </>
  );
}
