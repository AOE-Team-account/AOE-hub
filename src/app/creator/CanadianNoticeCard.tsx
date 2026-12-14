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
  target_type: string;
  target_id: string;
  received_at: string;
  status: "to_forward" | "forwarded" | "not_forwarded";
  forward_due_at: string;
  forwarded_at: string | null;
  not_forwarded_reason: string | null;
  claimant_told_at: string | null;
  suit_reported_at: string | null;
  retain_until: string;
  hold_reason: string;
};

const STATUS_KEYS = {
  to_forward: "nc.status.to_forward",
  forwarded: "nc.status.forwarded",
  not_forwarded: "nc.status.not_forwarded",
} as const;

export function CanadianNoticeCard() {
  const { t, lang } = useLanguage();
  const [rows, setRows] = useState<Row[]>([]);
  const [now, setNow] = useState(0);
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc("list_canadian_notices");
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
  const [noDemand, setNoDemand] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch("/api/moderation/canadian-notices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) {
        setFailure("");
        await load();
      } else if (!(await creatorLocked(d.error, res.status))) {
        setFailure(t("nc.failed", { error: d.error || String(res.status) }));
      }
    } catch {
      setFailure(t("nc.failed", { error: "network" }));
    } finally {
      setBusy(false);
    }
  };

  const handleStart = () => {
    void send({
      action: "start",
      notice_id: noticeId.trim(),
      no_demand: true,
      note: note.trim() || null,
    });
  };

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title">
        {t("nc.title")}
      </p>
      <p className="muted">{t("nc.help")}</p>

      <label>
        {t("nc.noticeId")}
        <input
          type="text"
          value={noticeId}
          onChange={(e) => setNoticeId(e.target.value)}
        />
      </label>

      <label>
        <input
          type="checkbox"
          checked={noDemand}
          onChange={(e) => setNoDemand(e.target.checked)}
        />
        {t("nc.noDemand")}
      </label>

      <label>
        {t("nc.note")}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} />
      </label>

      <Button
        size="small"
        variant="primary"
        disabled={!noticeId.trim() || !noDemand || busy}
        onClick={handleStart}
      >
        {t("nc.start")}
      </Button>

      {failure ? <p className="tiny">{failure}</p> : null}

      {rows.length === 0 ? (
        <p>{t("nc.empty")}</p>
      ) : (
        rows.map((row) => {
          const reason = reasons[row.id] ?? "";
          return (
            <div key={row.id}>
              <p>
                {t(STATUS_KEYS[row.status])} {row.notice_id.slice(0, 8)}
              </p>
              <p>{t("nc.row.received", { date: when(row.received_at) })}</p>
              {row.status === "to_forward" ? (
                <>
                  <p
                    style={
                      new Date(row.forward_due_at).getTime() < now
                        ? { color: "#b5471f" }
                        : undefined
                    }
                  >
                    {t("nc.row.due", { date: when(row.forward_due_at) })}
                  </p>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm(t("nc.forwardConfirm"))) return;
                      void send({ action: "forward", record_id: row.id });
                    }}
                  >
                    {t("nc.forward")}
                  </Button>
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) =>
                      setReasons((prev) => ({
                        ...prev,
                        [row.id]: e.target.value,
                      }))
                    }
                  />
                  <Button
                    size="small"
                    disabled={reason.trim().length < 3 || busy}
                    onClick={() =>
                      void send({
                        action: "not_forwarded",
                        record_id: row.id,
                        reason: reason.trim(),
                      })
                    }
                  >
                    {t("nc.notForwarded")}
                  </Button>
                </>
              ) : null}
              {row.status === "forwarded" ? (
                <p>
                  {t("nc.row.forwarded", { date: when(row.forwarded_at) })}
                </p>
              ) : null}
              {row.status === "not_forwarded" && row.not_forwarded_reason ? (
                <p className="tiny">{row.not_forwarded_reason}</p>
              ) : null}
              {row.status === "forwarded" ||
              row.status === "not_forwarded" ? (
                row.claimant_told_at ? (
                  <p>
                    {t("nc.row.senderTold", {
                      date: when(row.claimant_told_at),
                    })}
                  </p>
                ) : (
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void send({ action: "tell_sender", record_id: row.id })
                    }
                  >
                    {t("nc.tellSender")}
                  </Button>
                )
              ) : null}
              <p>{t("nc.row.keepUntil", { date: when(row.retain_until) })}</p>
              {row.suit_reported_at ? (
                <p>
                  {t("nc.row.suit", { date: when(row.suit_reported_at) })}
                </p>
              ) : (
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    void send({ action: "report_suit", record_id: row.id })
                  }
                >
                  {t("nc.reportSuit")}
                </Button>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
