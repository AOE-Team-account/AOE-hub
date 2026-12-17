"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { EditContentModal, type EditKind } from "@/components/ui/EditContentModal";
import { useSessionUserId } from "@/lib/auth/use-session-user-id";

/** Same id, ignoring letter case and spaces (ids are uuids). */
export function sameId(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The "⋯" menu on a post or a file. The person who wrote it sees Edit and Delete;
// everyone else who is signed in sees Report. A signed-out visitor who taps Report
// is asked to sign in first (the only time sign-in is offered here).
export function ItemMenu({ kind, id, authorId, onDeleted }: { kind: EditKind; id: string; authorId: string; onDeleted?: () => void }) {
  const { user } = useAuth();
  const { openReport } = useReport();
  const { t } = useLanguage();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const wrap = useRef<HTMLSpanElement | null>(null);
  const sessionId = useSessionUserId();
  const mine = sameId(user?.id, authorId) || sameId(sessionId, authorId);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const stop = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };

  async function remove() {
    setOpen(false);
    if (!confirm(t(kind === "file" ? "profile.confirmDeleteFile" : "profile.confirmDeletePost"))) return;
    const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, id }) });
    if (!res.ok) return window.alert(t("profile.deleteFailed"));
    if (onDeleted) onDeleted();
    else { router.push(kind === "file" ? "/files" : "/experience"); router.refresh(); }
  }

  if (!mine) {
    return (
      <button className="more-btn" onClick={(e) => { stop(e); openReport({ targetType: kind === "file" ? "file" : "experience-post", targetId: id }); }} aria-label={t("report.button")}>
        ⋯
      </button>
    );
  }

  return (
    <span ref={wrap} style={{ position: "relative", marginInlineStart: "auto" }} onClick={stop}>
      <button className="more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t("menu.more")} onClick={(e) => { stop(e); setOpen((o) => !o); }}>
        ⋯
      </button>
      {open && (
        <span role="menu" className="card" style={{ position: "absolute", insetInlineEnd: 0, top: "100%", zIndex: 30, padding: 4, margin: 0, display: "flex", flexDirection: "column", minWidth: 130 }}>
          <button role="menuitem" type="button" className="btn small" style={{ justifyContent: "flex-start" }} onClick={(e) => { stop(e); setOpen(false); setEditing(true); }}>{t("menu.edit")}</button>
          <button role="menuitem" type="button" className="btn small" style={{ justifyContent: "flex-start", color: "#b5471f" }} onClick={(e) => { stop(e); remove(); }}>{t("common.delete")}</button>
        </span>
      )}
      {editing && <EditContentModal kind={kind} id={id} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); router.refresh(); }} />}
    </span>
  );
}
