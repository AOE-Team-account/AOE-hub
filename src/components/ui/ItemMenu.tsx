"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { EditContentModal, type EditKind } from "@/components/ui/EditContentModal";
import { rememberDeleted } from "@/components/ui/DeletedNotice";
import { useSessionUserId } from "@/lib/auth/use-session-user-id";

/** Same id, ignoring letter case and spaces (ids are uuids). */
export function sameId(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The "⋯" menu on a post or a file. Shown ONLY to the person who wrote it
// (with Edit and Delete). Hidden completely from everyone else.
export function ItemMenu({ kind, id, authorId, onDeleted, linksOnly = false }: { kind: EditKind; id: string; authorId: string; onDeleted?: () => void; linksOnly?: boolean }) {
  const { user } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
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
    if (deleting) return;
    setOpen(false);
    if (!confirm(t(kind === "file" ? (linksOnly ? "profile.confirmDeleteLink" : "profile.confirmDeleteFile") : "profile.confirmDeletePost"))) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/my-content/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, id }) });
      if (!res.ok && res.status !== 404) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        return window.alert(body.error || t("profile.deleteFailed"));
      }
      if (onDeleted) onDeleted();
      else { rememberDeleted(kind === "file" ? "file" : "post"); router.push(kind === "file" ? "/files" : "/experience"); router.refresh(); }
    } finally {
      setDeleting(false);
    }
  }

  if (!mine) return null;

  return (
    <span ref={wrap} style={{ position: "relative", marginInlineStart: "auto" }} onClick={stop}>
      <button className="more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t("menu.more")} onClick={(e) => { stop(e); setOpen((o) => !o); }}>
        ⋯
      </button>
      {open && (
        <span role="menu" className="card" style={{ position: "absolute", insetInlineEnd: 0, top: "100%", zIndex: 30, padding: 4, margin: 0, display: "flex", flexDirection: "column", minWidth: 130 }}>
          <button role="menuitem" type="button" className="btn small" style={{ justifyContent: "flex-start" }} onClick={(e) => { stop(e); setOpen(false); setEditing(true); }}>{t("menu.edit")}</button>
          <button role="menuitem" type="button" className="btn small" disabled={deleting} style={{ justifyContent: "flex-start", color: "#b5471f" }} onClick={(e) => { stop(e); remove(); }}>{t("common.delete")}</button>
        </span>
      )}
      {editing && <EditContentModal kind={kind} id={id} linksOnly={linksOnly} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); router.refresh(); }} />}
    </span>
  );
}
