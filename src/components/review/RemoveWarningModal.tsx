"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { reasonText } from "@/lib/i18n/reasons";
import type { UiKey } from "@/lib/i18n/strings";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { creatorLocked } from "@/lib/creator-lock";

export interface ActiveWarningRow {
  id: string;
  item_kind: string;
  item_id: string;
  reason_code: string;
  level: "green" | "yellow" | "red";
  issued_role: string | null;
  created_at: string;
}

const KIND_KEY: Record<string, UiKey> = {
  file: "staff.kind.file",
  post: "staff.kind.post",
  comment: "staff.kind.comment",
};

export function RemoveWarningModal({
  userId,
  userName,
  open,
  onClose,
  onRemoved,
}: {
  userId: string;
  userName: string;
  open: boolean;
  onClose: () => void;
  onRemoved: (message: string) => void;
}) {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const [rows, setRows] = useState<ActiveWarningRow[] | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loading = open && rows === null && error === null;

  useEffect(() => {
    if (!open || !userId) return;
    let cancelled = false;
    const supabase = createClient();
    supabase
      .rpc("list_user_warnings", { p_user_id: userId })
      .then(async ({ data, error: err }) => {
        if (cancelled) return;
        if (err) {
          if (await creatorLocked(err.message)) return;
          setError(friendlyError(t, err.message));
          setRows([]);
          return;
        }
        setRows((data ?? []) as ActiveWarningRow[]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, userId, t]);

  async function doRemove(id: string) {
    setBusyId(id);
    setError(null);
    const supabase = createClient();
    const { error: err } = await supabase.rpc("remove_warning", { p_warning_id: id });
    setBusyId(null);
    if (err) {
      if (await creatorLocked(err.message)) return;
      setError(friendlyError(t, err.message));
      return;
    }
    setConfirmId(null);
    setRows((prev) => (prev ? prev.filter((w) => w.id !== id) : prev));
    onRemoved(t("staff.done.warningRemoved"));
    router.refresh();
  }

  return (
    <Modal open={open} onClose={onClose}>
      <p role="heading" aria-level={2} className="title">
        {t("staff.title.removeWarning")}
      </p>
      <p className="muted" style={{ marginBottom: 10 }}>
        {t("staff.help.removeWarning", { name: userName || t("staff.thisAccount") })}
      </p>
      {loading && <p className="muted">{t("staff.working")}</p>}
      {error && (
        <p className="muted" style={{ color: "#b5471f", marginBottom: 8 }}>
          {error}
        </p>
      )}
      {!loading && rows && rows.length === 0 && (
        <p className="muted">{t("staff.noActiveWarnings")}</p>
      )}
      {!loading && rows && rows.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
          {rows.map((w) => (
            <div
              key={w.id}
              className="card"
              style={{ margin: 0, padding: "10px 12px" }}
            >
              <div className="row between wrap" style={{ gap: 6, marginBottom: 4 }}>
                <span className="row wrap" style={{ gap: 6 }}>
                  <Badge variant={w.level === "red" ? "warn" : "neutral"}>
                    {t(`staff.level.${w.level}` as UiKey)}
                  </Badge>
                  <Badge variant="neutral">
                    {KIND_KEY[w.item_kind] ? t(KIND_KEY[w.item_kind]) : w.item_kind}
                  </Badge>
                </span>
                <span className="tiny">{new Date(w.created_at).toLocaleString(lang)}</span>
              </div>
              <p style={{ margin: "0 0 8px", fontSize: 13.5 }}>
                {reasonText(t, w.reason_code)}
              </p>
              <div className="row wrap" style={{ gap: 6 }}>
                {confirmId === w.id ? (
                  <>
                    <Button
                      size="small"
                      variant="danger"
                      disabled={busyId !== null}
                      onClick={() => doRemove(w.id)}
                    >
                      {busyId === w.id ? t("staff.working") : t("staff.confirmRemoveWarning")}
                    </Button>
                    <Button
                      size="small"
                      disabled={busyId !== null}
                      onClick={() => setConfirmId(null)}
                    >
                      {t("common.cancel")}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="small"
                    disabled={busyId !== null}
                    onClick={() => setConfirmId(w.id)}
                  >
                    {t("staff.removeWarning")}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <Button onClick={onClose}>{t("staff.close")}</Button>
      </div>
    </Modal>
  );
}
