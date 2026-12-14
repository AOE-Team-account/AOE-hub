"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { creatorLocked } from "@/lib/creator-lock";

interface CaseRow {
  notice_id: string;
  notice_status: string;
  notice_received_at: string;
  target_type: string | null;
  target_id: string | null;
  content_state: string;
  state_changed_at: string | null;
  decided_at: string | null;
  sender_told_at: string | null;
  sender_appeal_ends_at: string | null;
  counter_notice_id: string | null;
  counter_notice_status: string | null;
  counter_notice_received_at: string | null;
  restore_earliest_at: string | null;
  restore_latest_at: string | null;
  sent_to_claimant_at: string | null;
  suit_reported_at: string | null;
  open_appeals: number;
}

interface AppealRow {
  id: string; appellant: string; subject: string; notice_id: string | null; strike_id: string | null;
  message: string; created_at: string; window_ends_at: string; reply_due_at: string;
}

const STATE_KEYS = {
  live: "creator.takedown.state.live",
  under_review: "creator.takedown.state.under_review",
  removed: "creator.takedown.state.removed",
  restored: "creator.takedown.state.restored",
} as const;

const REASON_KEYS = {
  incomplete: "creator.takedown.reason.incomplete",
  not_the_member: "creator.takedown.reason.not_the_member",
  duplicate: "creator.takedown.reason.duplicate",
  other: "creator.takedown.reason.other",
} as const;

const APPELLANT_KEYS = {
  member: "creator.takedown.appellant.member",
  notice_sender: "creator.takedown.appellant.notice_sender",
} as const;

// Open notice cases, counter-notices with their timers, and open copyright
// appeals. The card only shows what the database returns and sends the
// Creator's actions; every rule is checked by the server.
// A Watcher sees the same card in the Watcher panel, limited by the database to cases about files and posts.
export function TakedownCasesCard({ forWatcher = false }: { forWatcher?: boolean }) {
  const { t, lang } = useLanguage();
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [appeals, setAppeals] = useState<AppealRow[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const supabase = createClient();
    const [queue, list] = await Promise.all([
      supabase.rpc("takedown_case_queue"),
      supabase.rpc("list_copyright_appeals"),
    ]);
    if (queue.error) await creatorLocked(queue.error.message);
    setCases((queue.data ?? []) as CaseRow[]);
    setAppeals((list.data ?? []) as AppealRow[]);
    setNow(Date.now());
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    setFlash(null);
    const res = await fetch("/api/moderation/takedown-cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok) {
      setFlash(t("creator.takedown.saved"));
      await load();
    } else if (!(await creatorLocked(d.error, res.status))) {
      setError(t("creator.takedown.failed", { error: d.error || String(res.status) }));
    }
    setBusy(false);
  }

  const when = (iso: string) => new Date(iso).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" });
  const stateText = (state: string) => {
    const key = STATE_KEYS[state as keyof typeof STATE_KEYS];
    return key ? t(key) : state;
  };
  const appellantText = (appellant: string) => {
    const key = APPELLANT_KEYS[appellant as keyof typeof APPELLANT_KEYS];
    return key ? t(key) : appellant;
  };

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("creator.takedown.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{forWatcher ? t("staff.takedown.watcherHelp") : t("creator.takedown.help")}</p>
      {flash && <p className="tiny" style={{ marginBottom: 8, color: "var(--accent-link)" }}>{flash}</p>}
      {error && <p className="tiny" style={{ marginBottom: 8, color: "#b5471f" }}>{error}</p>}
      {cases.length === 0 && appeals.length === 0 && <p className="tiny">{t("creator.takedown.empty")}</p>}

      {cases.map((c) => {
        const canRestore = c.restore_earliest_at ? now >= new Date(c.restore_earliest_at).getTime() : true;
        const cnId = c.counter_notice_id;
        return (
          <div key={c.notice_id} style={{ padding: "10px 0", borderTop: "1px solid var(--border)" }}>
            <p style={{ margin: "0 0 4px", fontWeight: 500 }}>
              {t("creator.takedown.notice", { id: c.notice_id.slice(0, 8), date: when(c.notice_received_at) })}
            </p>
            <p className="tiny" style={{ marginBottom: 6 }}>{t("creator.takedown.state", { state: stateText(c.content_state) })}</p>

            {c.notice_status === "open" && (
              <div className="row wrap" style={{ gap: 6, marginBottom: 6 }}>
                {c.content_state !== "under_review" && (
                  <Button size="small" disabled={busy} onClick={() => send({ action: "decide", notice_id: c.notice_id, decision: "under_review" })}>
                    {t("creator.takedown.review")}
                  </Button>
                )}
                <Button size="small" disabled={busy} onClick={() => send({ action: "decide", notice_id: c.notice_id, decision: "removed" })}>
                  {t("creator.takedown.remove")}
                </Button>
                <Button size="small" disabled={busy} onClick={() => send({ action: "decide", notice_id: c.notice_id, decision: "rejected" })}>
                  {t("creator.takedown.reject")}
                </Button>
              </div>
            )}

            {c.decided_at && (c.sender_told_at ? (
              <p className="tiny" style={{ marginBottom: 6 }}>
                {t("creator.takedown.senderToldUntil", {
                  date: when(c.sender_told_at),
                  until: c.sender_appeal_ends_at ? when(c.sender_appeal_ends_at) : "",
                })}
              </p>
            ) : (
              <div className="row wrap" style={{ gap: 6, marginBottom: 6 }}>
                <Button size="small" disabled={busy} onClick={() => send({ action: "tell_sender", notice_id: c.notice_id })}>
                  {t("creator.takedown.tellSender")}
                </Button>
              </div>
            ))}

            {cnId && c.counter_notice_status && (
              <div style={{ marginBottom: 6 }}>
                <p className="tiny" style={{ marginBottom: 4 }}>
                  {t("creator.takedown.cnReceived", { date: c.counter_notice_received_at ? when(c.counter_notice_received_at) : "" })}
                </p>

                {c.counter_notice_status === "received" && (
                  <div className="row wrap" style={{ gap: 6 }}>
                    <Button size="small" disabled={busy} onClick={() => send({ action: "forward", counter_notice_id: cnId })}>
                      {t("creator.takedown.forward")}
                    </Button>
                    <select
                      aria-label={t("creator.takedown.refuse")}
                      value={reasons[cnId] ?? ""}
                      disabled={busy}
                      onChange={(e) => setReasons({ ...reasons, [cnId]: e.target.value })}
                    >
                      <option value="">{t("staff.chooseReason")}</option>
                      {(Object.keys(REASON_KEYS) as (keyof typeof REASON_KEYS)[]).map((r) => (
                        <option key={r} value={r}>{t(REASON_KEYS[r])}</option>
                      ))}
                    </select>
                    <Button
                      size="small"
                      disabled={busy || !reasons[cnId]}
                      onClick={() => send({ action: "end", counter_notice_id: cnId, status: "rejected", reason: reasons[cnId] })}
                    >
                      {t("creator.takedown.refuse")}
                    </Button>
                  </div>
                )}

                {c.counter_notice_status === "forwarded" && (
                  <>
                    <p className="tiny" style={{ marginBottom: 4 }}>
                      {t("creator.takedown.cnSent", { date: c.sent_to_claimant_at ? when(c.sent_to_claimant_at) : "" })}
                    </p>
                    <p className="tiny" style={{ marginBottom: 6 }}>
                      {t("creator.takedown.window", {
                        from: c.restore_earliest_at ? when(c.restore_earliest_at) : "",
                        to: c.restore_latest_at ? when(c.restore_latest_at) : "",
                      })}
                    </p>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Button size="small" disabled={busy} onClick={() => {
                        if (window.confirm(t("creator.takedown.reportSuitConfirm"))) send({ action: "report_suit", counter_notice_id: cnId });
                      }}>
                        {t("creator.takedown.reportSuit")}
                      </Button>
                      <Button size="small" disabled={busy || !canRestore} onClick={() => {
                        if (window.confirm(t("creator.takedown.restoreConfirm"))) send({ action: "restore", counter_notice_id: cnId });
                      }}>
                        {t("creator.takedown.restore")}
                      </Button>
                    </div>
                    {!canRestore && c.restore_earliest_at && (
                      <p className="tiny" style={{ margin: "4px 0 0" }}>{t("creator.takedown.notYet", { date: when(c.restore_earliest_at) })}</p>
                    )}
                  </>
                )}

                {c.counter_notice_status === "suit_reported" && (
                  <>
                    <p className="tiny" style={{ marginBottom: 6 }}>
                      {t("creator.takedown.suit", { date: c.suit_reported_at ? when(c.suit_reported_at) : "" })}
                    </p>
                    <Button size="small" disabled={busy} onClick={() => send({ action: "end", counter_notice_id: cnId, status: "closed" })}>
                      {t("creator.takedown.close")}
                    </Button>
                  </>
                )}
              </div>
            )}

          </div>
        );
      })}

      {appeals.length > 0 && (
        <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
          <p className="label" style={{ fontWeight: 500, margin: "0 0 4px" }}>{t("creator.takedown.appeals")}</p>
          {appeals.map((a) => (
            <div key={a.id} style={{ padding: "6px 0" }}>
              <p className="tiny" style={{ margin: 0 }}>{appellantText(a.appellant)} · {when(a.created_at)}</p>
              <p style={{ margin: "2px 0 4px", whiteSpace: "pre-wrap" }}>{a.message}</p>
              <p className="tiny" style={{ marginBottom: 4 }}>{t("creator.takedown.replyDue", { date: when(a.reply_due_at) })}</p>
              <input
                value={notes[a.id] ?? ""}
                disabled={busy}
                maxLength={1000}
                placeholder={t("creator.takedown.note")}
                aria-label={t("creator.takedown.note")}
                onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })}
              />
              <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                <Button size="small" variant="primary" disabled={busy} onClick={() =>
                  send({ action: "decide_appeal", appeal_id: a.id, outcome: "upheld", note: notes[a.id]?.trim() ? notes[a.id].trim() : null })
                }>
                  {t("creator.takedown.uphold")}
                </Button>
                <Button size="small" disabled={busy} onClick={() =>
                  send({ action: "decide_appeal", appeal_id: a.id, outcome: "overturned", note: notes[a.id]?.trim() ? notes[a.id].trim() : null })
                }>
                  {t("creator.takedown.overturn")}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
