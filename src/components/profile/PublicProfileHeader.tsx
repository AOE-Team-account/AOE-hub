"use client";

import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Avatar } from "@/components/profile/Avatar";
import { FollowButton } from "@/components/profile/FollowButton";
import { ReportProfilePicture } from "@/components/profile/ReportProfilePicture";
import { sameId } from "@/components/ui/ItemMenu";
import { useSessionUserId } from "@/lib/auth/use-session-user-id";
import { lookBackgroundStyle } from "@/lib/profile-look";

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
    background?: string;
    memberSince: string;
    followers: number;
    following: number;
  };
  postsCount: number;
  filesCount: number;
}) {
  const { user: viewer } = useAuth();
  const { openReport } = useReport();
  const { t, lang } = useLanguage();
  const sessionId = useSessionUserId();
  const [followers, setFollowers] = useState(user.followers);

  const isSignedIn = Boolean(viewer?.id || sessionId);
  const isSelf = sameId(viewer?.id, user.id) || sameId(sessionId, user.id);

  function handleFollowChange(nextFollowing: boolean) {
    setFollowers((prev) => Math.max(0, prev + (nextFollowing ? 1 : -1)));
  }

  return (
    <>
      <div
        className={`card row between wrap${user.background === "night" ? " profile-header-night" : ""}`}
        style={{ gap: 12, ...lookBackgroundStyle({ background: user.background }) }}
      >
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
        <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
          <FollowButton targetUserId={user.id} onFollowChange={handleFollowChange} />
          {isSignedIn && !isSelf && (
            <button
              type="button"
              className="btn danger small report-btn"
              onClick={() => openReport({ targetType: "user", targetId: user.id })}
            >
              {t("report.userButton")}
            </button>
          )}
        </div>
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
        <div>
          <p className="title" style={{ margin: 0, color: "inherit" }}>{user.following.toLocaleString()}</p>
          <p className="tiny" style={{ color: "inherit", opacity: 0.78 }}>{t("profile.following")}</p>
        </div>
      </div>
    </>
  );
}
