"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";

export function FollowButton({
  targetUserId,
  onFollowChange,
}: {
  targetUserId: string;
  onFollowChange?: (nextFollowing: boolean) => void;
}) {
  const { t } = useLanguage();
  const { user, requireAuth, refreshProfile, patchUser } = useAuth();
  const router = useRouter();
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);

  const isSelf = Boolean(user && user.id === targetUserId);

  useEffect(() => {
    if (!user || isSelf) return;
    let cancelled = false;
    fetch(`/api/follow?userId=${encodeURIComponent(targetUserId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { following: false }))
      .then((d: { following?: boolean }) => {
        if (!cancelled) setFollowing(Boolean(d.following));
      })
      .catch(() => null);
    return () => { cancelled = true; };
  }, [user, targetUserId, isSelf]);

  // Never show Follow on your own profile.
  if (isSelf) return null;

  async function toggle() {
    if (!requireAuth() || busy) return;
    setBusy(true);
    const next = !following;
    const res = await fetch("/api/follow", {
      method: next ? "POST" : "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: targetUserId }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setFollowing(next);
      onFollowChange?.(next);
      if (user) {
        patchUser({ following: Math.max(0, (user.following ?? 0) + (next ? 1 : -1)) });
      }
      router.refresh();
      refreshProfile().catch(() => null);
    }
  }

  return (
    <Button variant={following ? "default" : "primary"} disabled={busy} onClick={toggle}>
      {following ? t("profile.unfollow") : t("profile.follow")}
    </Button>
  );
}
