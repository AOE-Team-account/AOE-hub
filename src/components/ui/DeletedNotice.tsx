"use client";

import { useSyncExternalStore } from "react";
import { useLanguage } from "@/contexts/LanguageContext";

export const DELETED_NOTICE_KEY = "aoe.deletedNotice";

/** Remembers that a post or file was just deleted, so the board can say so. */
export function rememberDeleted(kind: "post" | "file") {
  shown = undefined;
  try { sessionStorage.setItem(DELETED_NOTICE_KEY, kind); } catch { /* storage blocked */ }
}

let shown: string | null | undefined;
const listeners = new Set<() => void>();
function readNotice() {
  if (shown === undefined) {
    try {
      shown = sessionStorage.getItem(DELETED_NOTICE_KEY);
      if (shown) sessionStorage.removeItem(DELETED_NOTICE_KEY);
    } catch { shown = null; }
  }
  return shown;
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Shown once at the top of a board after the owner deletes a post or file. */
export function DeletedNotice() {
  const { t } = useLanguage();
  const kind = useSyncExternalStore(subscribe, readNotice, () => null);
  if (!kind) return null;
  return (
    <p role="status" className="notice" style={{ margin: "0 0 12px" }}>
      {t(kind === "file" ? "delete.doneFile" : "delete.donePost")}
    </p>
  );
}
