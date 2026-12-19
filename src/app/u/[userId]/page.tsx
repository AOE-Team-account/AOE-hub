import { notFound } from "next/navigation";
import { getUserById } from "@/lib/data/users";
import { listFilePosts } from "@/lib/data/files";
import { listExperiencePosts } from "@/lib/data/experience";
import { getServerT } from "@/lib/i18n/server";
import { publicDisplayName } from "@/lib/profile";
import { BackLink } from "@/components/ui/BackLink";
import { CardPreview } from "@/components/ui/CardPreview";
import { FollowButton } from "@/components/profile/FollowButton";
import { Avatar } from "@/components/profile/Avatar";
import { ReportProfilePicture } from "@/components/profile/ReportProfilePicture";
import { AuthorAvatar } from "@/components/ui/AuthorAvatar";
import Link from "next/link";

export const dynamic = "force-dynamic";

function ProfileCard({ href, author, shownName, logo, preview, foot }: {
  href: string; author: { id: string; initials: string; avatarV?: string; avatarRingV?: string; frame: string };
  shownName: string; logo?: boolean; preview: React.ReactNode; foot: React.ReactNode;
}) {
  return (
    <div className="card board-card profile-card">
      <div className="row wrap card-meta" style={{ gap: 6, marginBottom: 6 }}>
        {logo ? <AuthorAvatar logo name="AOEhub" /> : <AuthorAvatar userId={author.id} name={shownName} initials={author.initials} avatarV={author.avatarV} ringV={author.avatarRingV} frame={author.frame} />}
        <span style={{ fontWeight: 500, fontSize: 13 }}>{logo ? "AOEhub" : shownName}</span>
      </div>
      {preview}
      <p className="tiny card-foot">{foot}</p>
      <Link href={href} className="card-cover" aria-label={typeof foot === "string" ? foot : undefined} tabIndex={-1} />
    </div>
  );
}

export default async function PublicProfilePage({ params }: PageProps<"/u/[userId]">) {
  const { t, lang } = await getServerT();
  const { userId } = await params;
  const user = await getUserById(userId);
  if (!user) notFound();

  const shownName = publicDisplayName(user);
  const [files, posts] = await Promise.all([listFilePosts(), listExperiencePosts()]);
  const userFiles = files.filter((f) => f.authorId === userId);
  const userPosts = posts.filter((p) => p.authorId === userId && !p.isAnnouncement);

  return (
    <>
      <BackLink href="/experience" label={t("common.back")} />
      <div className="card row between">
        <div className="row" style={{ gap: 14 }}>
          <Avatar userId={user.id} initials={user.initials} avatarV={user.avatarV} ringV={user.avatarRingV} frame={user.frame} size={60} />
          <div>
            <p role="heading" aria-level={2} className="title" style={{ margin: 0, color: "inherit" }}>{user.name}</p>
            {user.displayName && user.displayName.trim() && user.displayName.trim() !== user.name && (
              <p className="tiny" style={{ margin: "2px 0 0", opacity: 0.8 }}>{t("profile.displayName")}: {user.displayName}</p>
            )}
            <p className="tiny" style={{ color: "inherit", opacity: 0.8 }}>
              {t("u.memberSince", {
                date: new Date(user.memberSince).toLocaleDateString(lang, { month: "long", year: "numeric" }),
                followers: user.followers.toLocaleString(),
              })}
            </p>
            {(user.avatarV || user.avatarRingV) && <ReportProfilePicture userId={user.id} />}
          </div>
        </div>
        <FollowButton targetUserId={user.id} />
      </div>

      <div className="card row wrap" style={{ gap: 18 }}>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{userPosts.length.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.posts")}</p>
        </div>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{userFiles.length.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.files")}</p>
        </div>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{user.followers.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.followers")}</p>
        </div>
      </div>

      {userFiles.length > 0 && (
        <>
          <p className="label" style={{ fontWeight: 500, margin: "18px 0 8px" }}>{t("u.files")}</p>
          <div className="board-grid">
          {userFiles.map((f) => (
            <ProfileCard
              key={f.id}
              href={`/files/${f.id}`}
              author={user}
              shownName={shownName}
              preview={<CardPreview type="file" id={f.id} title={f.title} body={f.description} bodyField="description" words={40} />}
              foot={t("u.fileBoard", { n: f.views.toLocaleString() })}
            />
          ))}
          </div>
        </>
      )}

      {userPosts.length > 0 && (
        <>
          <p className="label" style={{ fontWeight: 500, margin: "18px 0 8px" }}>{t("u.recentPosts")}</p>
          <div className="board-grid">
          {userPosts.map((p) => (
            <ProfileCard
              key={p.id}
              href={p.board === "buzzora" ? `/buzzora/${p.id}` : `/experience/${p.id}`}
              author={user}
              shownName={shownName}
              logo={p.board === "buzzora" || !!p.linkUrl}
              preview={<CardPreview type="experience-post" id={p.id} title={p.title} body={p.body} words={40} />}
              foot={t("u.expBoard", { n: p.replyCount })}
            />
          ))}
          </div>
        </>
      )}
    </>
  );
}
