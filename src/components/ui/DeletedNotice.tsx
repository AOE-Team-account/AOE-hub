"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

export const DELETED_NOTICE_KEY = "aoe.deletedNotice";

/** Remembers that a post or file was just deleted, so the board can say so. */
export function rememberDeleted(kind: "post" | "file") {
  try { sessionStorage.setItem(DELETED_NOTICE_KEY, kind); } catch { /* storage blocked */ }
}

/** Shown once at the top of a board after the owner deletes a post or file. */
export function DeletedNotice() {
  const { t } = useLanguage();
  const [kind, setKind] = useState<string | null>(null);
  useEffect(() => {
    try {
      const v = sessionStorage.getItem(DELETED_NOTICE_KEY);
      if (v) {
        sessionStorage.removeItem(DELETED_NOTICE_KEY);
        setKind(v);
      }
    } catch { /* storage blocked */ }
  }, []);
  if (!kind) return null;
  return (
    <p role="status" className="notice" style={{ margin: "0 0 12px" }}>
      {t(kind === "file" ? "delete.doneFile" : "delete.donePost")}
    </p>
  );
}
