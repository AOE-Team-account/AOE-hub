"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLanguage } from "@/contexts/LanguageContext";
import { CREATOR_LOCKED_EVENT } from "@/lib/creator-lock";

// Shown once, at the top of the Creator panel, when any Creator action finds the panel locked after
// 30 minutes without use. Every Creator call path reports to it through creatorLocked() (src/lib/creator-lock.ts).
export function CreatorLockedBanner() {
  const { t } = useLanguage();
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    const on = () => setLocked(true);
    window.addEventListener(CREATOR_LOCKED_EVENT, on);
    return () => window.removeEventListener(CREATOR_LOCKED_EVENT, on);
  }, []);
  if (!locked) return null;
  return (
    <div className="banner-wrap" role="alert" style={{ margin: "0 0 12px", padding: 0 }}>
      <div className="banner-box">
        <span>{t("creator.locked.message")}</span>
        <Link href="/creator/unlock" className="btn small primary">{t("creator.locked.unlock")}</Link>
      </div>
    </div>
  );
}
