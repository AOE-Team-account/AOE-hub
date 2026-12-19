"use client";

import { useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Avatar } from "@/components/profile/Avatar";
import { FollowButton } from "@/components/profile/FollowButton";
import { ReportProfilePicture } from "@/components/profile/ReportProfilePicture";

export function PublicProfileHeader({
  user,
  postsCount,
  filesCount,
}: {
  user: {
    id: string;
    name: string;
    displayName?: string;
    initials: string;
    avatarV?: string;
    avatarRingV?: string;
    frame: string;
    memberSince: string;
    followers: number;
  };
  postsCount: number;
  filesCount: number;
}) {
  const { t, lang } = useLanguage();
  const [followers, setFollowers] = useState(user.followers);

  function handleFollowChange(nextFollowing: boolean) {
    setFollowers((prev) => Math.max(0, prev + (nextFollowing ? 1 : -1)));
  }

  return (
    <>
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
                followers: followers.toLocaleString(),
              })}
            </p>
            {(user.avatarV || user.avatarRingV) && <ReportProfilePicture userId={user.id} />}
          </div>
        </div>
        <FollowButton targetUserId={user.id} onFollowChange={handleFollowChange} />
      </div>

      <div className="card row wrap" style={{ gap: 18 }}>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{postsCount.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.posts")}</p>
        </div>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{filesCount.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.files")}</p>
        </div>
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{followers.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.followers")}</p>
        </div>
      </div>
    </>
  );
}
