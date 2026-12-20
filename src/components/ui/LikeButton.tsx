"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";

export type LikeTargetType = "experience-post" | "file";

const counts = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
function setSharedCount(key: string, n: number) {
  counts.set(key, Math.max(0, n));
  listeners.forEach((fn) => fn());
}

/** Displays live-synced Likes count right beside Views on detail headers. */
export function LikesCount({
  targetType,
  targetId,
  initialCount,
}: {
  targetType: LikeTargetType;
  targetId: string;
  initialCount: number;
}) {
  const { t } = useLanguage();
  const key = `${targetType}:${targetId}`;
  const count = useSyncExternalStore(
    subscribe,
    () => counts.get(key) ?? initialCount,
    () => initialCount
  );
  return <span>{t("like.count", { n: count.toLocaleString() })}</span>;
}

export function LikeButton({
  targetType,
  targetId,
  initialCount,
  initialLiked = false,
}: {
  targetType: LikeTargetType;
  targetId: string;
  initialCount: number;
  initialLiked?: boolean;
}) {
  const { t } = useLanguage();
  const { user, requireAuth } = useAuth();
  const key = `${targetType}:${targetId}`;
  const [liked, setLiked] = useState(initialLiked);
  const [count, setCount] = useState(initialCount);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCount(initialCount);
    setLiked(initialLiked);
    setSharedCount(key, initialCount);
  }, [key, initialCount, initialLiked]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    fetch(`/api/likes?targetType=${encodeURIComponent(targetType)}&targetId=${encodeURIComponent(targetId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { liked?: boolean; likesCount?: number } | null) => {
        if (cancelled || !d) return;
        if (typeof d.liked === "boolean") setLiked(d.liked);
        if (typeof d.likesCount === "number") {
          setCount(d.likesCount);
          setSharedCount(key, d.likesCount);
        }
      })
      .catch(() => null);
    return () => { cancelled = true; };
  }, [user, targetType, targetId, key]);

  async function toggle() {
    if (!requireAuth() || busy) return;
    const prevLiked = liked;
    const prevCount = count;
    const nextLiked = !prevLiked;
    const nextCount = Math.max(0, prevCount + (nextLiked ? 1 : -1));
    setLiked(nextLiked);
    setCount(nextCount);
    setSharedCount(key, nextCount);
    setBusy(true);

    const res = await fetch("/api/likes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetType, targetId }),
    }).catch(() => null);
    setBusy(false);

    if (!res?.ok) {
      setLiked(prevLiked);
      setCount(prevCount);
      setSharedCount(key, prevCount);
      return;
    }
    const data = (await res.json().catch(() => null)) as { liked?: boolean; likesCount?: number } | null;
    if (data && typeof data.liked === "boolean" && typeof data.likesCount === "number") {
      setLiked(data.liked);
      setCount(data.likesCount);
      setSharedCount(key, data.likesCount);
    }
  }

  return (
    <button
      type="button"
      className={`btn small like-btn${liked ? " liked" : ""}`}
      aria-pressed={liked}
      disabled={busy}
      onClick={toggle}
    >
      <span aria-hidden="true">{liked ? "♥" : "♡"}</span>
      <span>{liked ? t("like.liked") : t("like.button")}</span>
      <span style={{ opacity: 0.9 }}>{count.toLocaleString()}</span>
    </button>
  );
}
