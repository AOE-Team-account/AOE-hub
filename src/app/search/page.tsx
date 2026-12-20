import Link from "next/link";
import { listBuzzoraPosts, listExperiencePosts } from "@/lib/data/experience";
import { listFilePosts } from "@/lib/data/files";
import { getServerT } from "@/lib/i18n/server";
import { createClient } from "@/lib/supabase/server";
import { PUBLIC_PROFILE_COLUMNS, publicDisplayName, userFromProfileRow, type ProfileRow } from "@/lib/profile";
import { BackLink } from "@/components/ui/BackLink";
import { CardPreview } from "@/components/ui/CardPreview";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import { Translated } from "@/components/ui/Translated";
import { Badge } from "@/components/ui/Badge";
import type { User } from "@/lib/types";

export const dynamic = "force-dynamic";

function matchesQuery(q: string, fields: (string | null | undefined)[]): boolean {
  const needle = q.toLowerCase();
  return fields.some((f) => (f ?? "").toLowerCase().includes(needle));
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { t } = await getServerT();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();

  const [allPosts, allBuzzora, allFiles] = q
    ? await Promise.all([listExperiencePosts(), listBuzzoraPosts(), listFilePosts()])
    : [[], [], []];

  const matchingPosts = q
    ? allPosts.filter(
        (p) =>
          !p.isAi &&
          matchesQuery(q, [p.title, p.body, p.category, p.customKind])
      )
    : [];

  const matchingBuzzora = q
    ? allBuzzora.filter((p) =>
        matchesQuery(q, [p.title, p.body, p.buzzKind, p.country])
      )
    : [];

  const matchingFiles = q
    ? allFiles.filter((f) =>
        matchesQuery(q, [f.title, f.description, f.section, f.mediaType])
      )
    : [];

  const authorIds = [
    ...new Set([
      ...matchingPosts.map((p) => p.authorId),
      ...matchingBuzzora.map((p) => p.authorId),
      ...matchingFiles.map((f) => f.authorId),
    ]),
  ];

  const authors: Record<string, User> = {};
  if (authorIds.length > 0) {
    const supabase = await createClient();
    const { data: rows } = await supabase
      .from("profiles")
      .select(PUBLIC_PROFILE_COLUMNS)
      .in("id", authorIds);
    for (const row of rows ?? []) {
      const u = userFromProfileRow(row as ProfileRow);
      authors[u.id] = u;
    }
  }

  const total = matchingPosts.length + matchingBuzzora.length + matchingFiles.length;

  return (
    <>
      <BackLink href="/experience" label={t("common.back")} />
      <div className="card" style={{ marginBottom: 16 }}>
        <h1 className="title" style={{ margin: "0 0 10px", fontSize: 21 }}>
          {t("search.title")}
        </h1>
        <form action="/search" method="get" className="row wrap" style={{ gap: 8 }}>
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder={t("nav.searchPlaceholder")}
            aria-label={t("nav.searchPlaceholder")}
            style={{ flex: "1 1 240px" }}
          />
          <button type="submit" className="btn primary">
            {t("nav.search")}
          </button>
        </form>
        {q && (
          <p className="tiny" style={{ margin: "10px 0 0" }}>
            {t("search.summaryAll", {
              q,
              total,
              posts: matchingPosts.length,
              buzzora: matchingBuzzora.length,
              files: matchingFiles.length,
            })}
          </p>
        )}
      </div>

      {!q && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>{t("search.prompt")}</p>
        </div>
      )}

      {q && total === 0 && (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>{t("search.empty", { q })}</p>
        </div>
      )}

      {matchingPosts.length > 0 && (
        <section style={{ marginBottom: 22 }}>
          <div className="row between wrap" style={{ marginBottom: 8, alignItems: "center" }}>
            <h2 className="label" style={{ fontWeight: 600, margin: 0 }}>
              {t("search.experienceHeading", { n: matchingPosts.length })}
            </h2>
            <Link href="/experience" className="tiny" style={{ color: "var(--accent-link)" }}>
              {t("search.browseExperience")} →
            </Link>
          </div>
          <div className="board-grid">
            {matchingPosts.map((p) => {
              const a = authors[p.authorId];
              const shownName = a ? publicDisplayName(a) : t("common.member");
              return (
                <div key={p.id} className="card board-card">
                  <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
                    {a && (
                      <AuthorAvatar
                        userId={a.id}
                        name={shownName}
                        initials={a.initials}
                        avatarV={a.avatarV}
                        ringV={a.avatarRingV}
                        frame={a.frame}
                      />
                    )}
                    <span style={{ fontWeight: 500, fontSize: 13 }}>{shownName}</span>
                    {p.customKind ? <Badge variant="neutral"><Translated type="experience-post" id={p.id} field="custom_kind" text={p.customKind} as="span" /></Badge> : null}
                  </div>
                  <CardPreview type="experience-post" id={p.id} title={p.title} body={p.body} words={36} />
                  <p className="tiny card-foot">{t("u.expBoard", { n: p.replyCount })}</p>
                  <Link href={`/experience/${p.id}`} className="card-cover" aria-label={p.title || t("search.browseExperience")} tabIndex={-1} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {matchingBuzzora.length > 0 && (
        <section style={{ marginBottom: 22 }}>
          <div className="row between wrap" style={{ marginBottom: 8, alignItems: "center" }}>
            <h2 className="label" style={{ fontWeight: 600, margin: 0 }}>
              {t("search.buzzoraHeading", { n: matchingBuzzora.length })}
            </h2>
            <Link href="/buzzora" className="tiny" style={{ color: "var(--accent-link)" }}>
              {t("search.browseBuzzora")} →
            </Link>
          </div>
          <div className="board-grid">
            {matchingBuzzora.map((p) => {
              const pa = p.posterAvatar;
              const shownName = pa ? pa.name : "AOEhub";
              return (
                <div key={p.id} className="card board-card">
                  <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
                    {pa ? (
                      <AuthorAvatar
                        userId={pa.userId}
                        name={pa.name}
                        initials={pa.initials}
                        avatarV={pa.avatarV}
                        ringV={pa.avatarRingV}
                        frame={pa.frame}
                      />
                    ) : (
                      <AuthorAvatar logo name="AOEhub" />
                    )}
                    <span style={{ fontWeight: 500, fontSize: 13 }}>{shownName}</span>
                    <Badge variant="neutral">{t("tabs.buzzora")}</Badge>
                  </div>
                  <CardPreview type="experience-post" id={p.id} title={p.title} body={p.body} words={36} />
                  <p className="tiny card-foot">{t("u.expBoard", { n: p.replyCount })}</p>
                  <Link href={`/buzzora/${p.id}`} className="card-cover" aria-label={p.title || t("tabs.buzzora")} tabIndex={-1} />
                </div>
              );
            })}
          </div>
        </section>
      )}

      {matchingFiles.length > 0 && (
        <section>
          <div className="row between wrap" style={{ marginBottom: 8, alignItems: "center" }}>
            <h2 className="label" style={{ fontWeight: 600, margin: 0 }}>
              {t("search.filesHeading", { n: matchingFiles.length })}
            </h2>
            <Link href={`/files?q=${encodeURIComponent(q)}`} className="tiny" style={{ color: "var(--accent-link)" }}>
              {t("search.browseFiles")} →
            </Link>
          </div>
          <div className="board-grid">
            {matchingFiles.map((f) => {
              const a = authors[f.authorId];
              const shownName = a ? publicDisplayName(a) : t("common.member");
              return (
                <div key={f.id} className="card board-card">
                  <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
                    {a && (
                      <AuthorAvatar
                        userId={a.id}
                        name={shownName}
                        initials={a.initials}
                        avatarV={a.avatarV}
                        ringV={a.avatarRingV}
                        frame={a.frame}
                      />
                    )}
                    <span style={{ fontWeight: 500, fontSize: 13 }}>{shownName}</span>
                    <Badge>{t(f.authorship === "original" ? "files.badge.original" : f.authorship === "remix" ? "files.badge.remix" : "files.badge.found")}</Badge>
                  </div>
                  <CardPreview type="file" id={f.id} title={f.title} body={f.description} bodyField="description" words={36} />
                  <p className="tiny card-foot">{t("u.fileBoard", { n: f.views.toLocaleString() })}</p>
                  <Link href={`/files/${f.id}`} className="card-cover" aria-label={f.title} tabIndex={-1} />
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
