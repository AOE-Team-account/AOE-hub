"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/contexts/AuthContext";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { useSessionUserId } from "@/lib/auth/use-session-user-id";
import { sameId } from "@/components/ui/ItemMenu";

// The "⋯" menu on a comment or reply. The person who wrote it sees Edit (migration 57)
// and Delete (migration 51, delete_my_comment); everyone else sees Report.
export function CommentMenu({
  commentId,
  authorId,
  onDeleted,
  onEdit,
}: {
  commentId: string;
  authorId: string;
  onDeleted: (id: string) => void;
  onEdit?: () => void;
}) {
  const { user } = useAuth();
  const sessionId = useSessionUserId();
  const { openReport } = useReport();
  const { t } = useLanguage();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrap = useRef<HTMLSpanElement | null>(null);
  const mine = sameId(user?.id, authorId) || sameId(sessionId, authorId);
  const canEdit = Boolean(onEdit && mine && !user?.restrictedUntil);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const stop = (e: React.MouseEvent) => { e.stopPropagation(); e.preventDefault(); };

  async function remove() {
    setOpen(false);
    if (!window.confirm(t("discussion.deleteConfirm"))) return;
    setBusy(true);
    const { error } = await createClient().rpc("delete_my_comment", { p_id: commentId });
    setBusy(false);
    if (error) { window.alert(t("discussion.deleteFailed")); return; }
    onDeleted(commentId);
    router.refresh();
  }

  if (!mine) {
    return (
      <button type="button" className="more-btn" onClick={(e) => { stop(e); openReport({ targetType: "comment", targetId: commentId }); }} aria-label={t("report.button")}>
        ⋯
      </button>
    );
  }

  return (
    <span ref={wrap} style={{ position: "relative", display: "inline-block" }} onClick={stop}>
      <button type="button" className="more-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t("menu.more")} disabled={busy} onClick={(e) => { stop(e); setOpen((o) => !o); }}>
        ⋯
      </button>
      {open && (
        <span role="menu" className="card" style={{ position: "absolute", insetInlineEnd: 0, top: "100%", zIndex: 30, padding: 4, margin: 0, display: "flex", flexDirection: "column", minWidth: 130, gap: 2 }}>
          {canEdit && (
            <button role="menuitem" type="button" className="btn small" style={{ justifyContent: "flex-start" }} onClick={(e) => { stop(e); setOpen(false); onEdit?.(); }}>
              {t("discussion.edit")}
            </button>
          )}
          <button role="menuitem" type="button" className="btn small" style={{ justifyContent: "flex-start", color: "#b5471f" }} onClick={(e) => { stop(e); remove(); }}>
            {t("common.delete")}
          </button>
        </span>
      )}
    </span>
  );
}
