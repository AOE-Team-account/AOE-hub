"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { creatorLocked } from "@/lib/creator-lock";

type Row = {
  id: string;
  notice_id: string;
  user_id: string | null;
  reason: string;
  action: string;
  decided_at: string;
  suspended_until: string | null;
  lifted_at: string | null;
  staff_note: string | null;
  sender_records: number;
};

const REASON_KEYS = {
  own_or_allowed_material: "nm.reason.1",
  repeated_rejected_claim: "nm.reason.2",
  harassment: "nm.reason.3",
  demand_for_money_or_data: "nm.reason.4",
  other: "nm.reason.5",
} as const;

export function NotifierMisuseCard() {
  const { t, lang } = useLanguage();
  const [rows, setRows] = useState<Row[]>([]);
  const [now, setNow] = useState(0);
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc("list_notifier_misuse");
    if (error) await creatorLocked(error.message);
    setRows((data ?? []) as Row[]);
    setNow(Date.now());
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const when = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(lang, {
          year: "numeric",
          month: "long",
          day: "numeric",
        })
      : "";

  const [noticeId, setNoticeId] = useState("");
  const [memberId, setMemberId] = useState("");
  const [reason, setReason] =
    useState<keyof typeof REASON_KEYS>("own_or_allowed_material");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const handleMark = async () => {
    if (!window.confirm(t("nm.markConfirm"))) return;
    setBusy(true);
    try {
      const res = await fetch("/api/moderation/notifier-misuse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "record",
          notice_id: noticeId.trim(),
          reason,
          member_id: memberId.trim() || null,
          note: note.trim() || null,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) {
        const base =
          d.result.action === "warning"
            ? t("nm.resultWarning")
            : t("nm.resultSuspension", {
                date: when(d.result.suspended_until),
              });
        setMessage(
          d.emailed === false ? `${base} ${t("nm.noMail")}` : base,
        );
        await load();
      } else if (!(await creatorLocked(d.error, res.status))) {
        setMessage(t("nm.failed", { error: d.error || String(res.status) }));
      }
    } catch {
      setMessage(t("nm.failed", { error: "network" }));
    } finally {
      setBusy(false);
    }
  };

  const handleLift = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/moderation/notifier-misuse", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "lift", record_id: id }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) {
        await load();
      } else if (!(await creatorLocked(d.error, res.status))) {
        setMessage(t("nm.failed", { error: d.error || String(res.status) }));
      }
    } catch {
      setMessage(t("nm.failed", { error: "network" }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title">
        {t("nm.title")}
      </p>
      <p className="muted">{t("nm.help")}</p>

      <label>
        {t("nm.noticeId")}
        <input
          type="text"
          value={noticeId}
          onChange={(e) => setNoticeId(e.target.value)}
        />
      </label>

      <label>
        {t("nm.memberId")}
        <input
          type="text"
          value={memberId}
          onChange={(e) => setMemberId(e.target.value)}
        />
      </label>

      <label>
        {t("nm.reason")}
        <select
          value={reason}
          onChange={(e) =>
            setReason(e.target.value as keyof typeof REASON_KEYS)
          }
        >
          <option value="own_or_allowed_material">
            {t("nm.reason.1")}
          </option>
          <option value="repeated_rejected_claim">
            {t("nm.reason.2")}
          </option>
          <option value="harassment">{t("nm.reason.3")}</option>
          <option value="demand_for_money_or_data">
            {t("nm.reason.4")}
          </option>
          <option value="other">{t("nm.reason.5")}</option>
        </select>
      </label>

      <label>
        {t("nm.note")}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} />
      </label>

      <Button
        size="small"
        variant="primary"
        disabled={!noticeId.trim() || busy}
        onClick={handleMark}
      >
        {t("nm.mark")}
      </Button>

      {message ? <p className="tiny">{message}</p> : null}

      {rows.length === 0 ? (
        <p>{t("nm.empty")}</p>
      ) : (
        rows.map((row) => {
          const reasonKey =
            REASON_KEYS[row.reason as keyof typeof REASON_KEYS];
          const reasonText = reasonKey ? t(reasonKey) : row.reason;
          const canLift =
            row.action === "suspension" &&
            !row.lifted_at &&
            row.suspended_until &&
            new Date(row.suspended_until).getTime() > now;
          return (
            <div key={row.id}>
              <p>
                {reasonText} {row.notice_id.slice(0, 8)}
              </p>
              {row.action === "warning" ? (
                <p>
                  {t("nm.row.warning", { date: when(row.decided_at) })}
                </p>
              ) : row.action === "suspension" ? (
                <p>
                  {row.lifted_at
                    ? t("nm.row.lifted", {
                        date: when(row.lifted_at),
                      })
                    : t("nm.row.suspension", {
                        date: when(row.suspended_until),
                      })}
                </p>
              ) : null}
              {canLift ? (
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => handleLift(row.id)}
                >
                  {t("nm.lift")}
                </Button>
              ) : null}
              <p>{t("nm.row.count", { count: row.sender_records })}</p>
              {row.staff_note ? (
                <p className="tiny">{row.staff_note}</p>
              ) : null}
            </div>
          );
        })
      )}
    </div>
  );
}
