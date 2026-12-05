"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/Button";
import { monthsLater } from "@/lib/moderation/appeal-window";
import { friendlyError } from "@/lib/i18n/friendly-error";

interface ContentState {
  target_type: string;
  target_id: string;
  state: string;
  notice_id: string | null;
  changed_at: string;
}

interface CounterNotice {
  id: string;
  notice_id: string;
  status: string;
  received_at: string | null;
  sent_to_claimant_at: string | null;
  restore_earliest_at: string | null;
  restore_latest_at: string | null;
  suit_reported_at: string | null;
  restored_at: string | null;
  rejected_reason: string | null;
}

interface Strike {
  id: string;
  notice_id: string | null;
  created_at: string;
  cleared_at: string | null;
}

interface CopyrightAppeal {
  id: string;
  subject: string;
  notice_id: string | null;
  strike_id: string | null;
  status: string;
  created_at: string;
  message: string;
  decision_note: string | null;
}

const STATE_KEYS = {
  under_review: "cc.state.under_review",
  removed: "cc.state.removed",
  restored: "cc.state.restored",
} as const;

const REASON_KEYS = {
  incomplete: "cc.reason.incomplete",
  not_the_member: "cc.reason.not_the_member",
  duplicate: "cc.reason.duplicate",
  other: "cc.reason.other",
} as const;

const APPEAL_STATUS_KEYS = {
  open: "appeal.status.open",
  upheld: "appeal.status.upheld",
  overturned: "appeal.status.overturned",
} as const;

const OPEN_COUNTER_NOTICE = ["received", "forwarded", "suit_reported"];
const OPEN_APPEAL = ["open"];

// The member's own copyright cases: what happened to their items after a
// notice, the timers both sides can see, and their copyright appeals. The
// database only returns their rows and checks every deadline itself.
export function CopyrightCasesCard() {
  const { t, lang } = useLanguage();
  const [loaded, setLoaded] = useState(false);
const [windowMonths, setWindowMonths] = useState(6);
  const [states, setStates] = useState<ContentState[]>([]);
  const [notices, setNotices] = useState<CounterNotice[]>([]);
  const [strikes, setStrikes] = useState<Strike[]>([]);
  const [appeals, setAppeals] = useState<CopyrightAppeal[]>([]);
  const [box, setBox] = useState<{ subject: "strike" | "removal"; subject_id: string } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const { data: windowMonthsData } = await supabase.rpc("copyright_appeal_window_months");
const [stateRes, noticeRes, strikeRes, appealRes] = await Promise.all([
      supabase.from("content_states").select("target_type, target_id, state, notice_id, changed_at"),
      supabase
        .from("counter_notices")
        .select(
          "id, notice_id, status, received_at, sent_to_claimant_at, restore_earliest_at, restore_latest_at, suit_reported_at, restored_at, rejected_reason"
        )
        .order("received_at", { ascending: false }),
      supabase.from("copyright_strikes").select("id, notice_id, created_at, cleared_at").is("cleared_at", null),
      supabase
        .from("copyright_appeals")
        .select("id, subject, notice_id, strike_id, status, created_at, message, decision_note")
        .order("created_at", { ascending: false }),
    ]);
    setWindowMonths(
  typeof windowMonthsData === "number" &&
    Number.isInteger(windowMonthsData) &&
    windowMonthsData >= 6 &&
    windowMonthsData <= 24
    ? windowMonthsData
    : 6,
);
setStates((stateRes.data ?? []) as ContentState[]);
    setNotices((noticeRes.data ?? []) as CounterNotice[]);
    setStrikes((strikeRes.data ?? []) as Strike[]);
    setAppeals((appealRes.data ?? []) as CopyrightAppeal[]);
    setLoaded(true);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const date = (value: string | null | undefined) =>
    value ? new Date(value).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" }) : "";
  // Appeal deadlines are computed and shown in UTC, matching the database.
  const utcDate = (value: string | null | undefined) =>
    value
      ? new Date(value).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })
      : "";

  const newestNotice = (noticeId: string | null) => notices.find((n) => n.notice_id === noticeId);
  const hasOpenNotice = (noticeId: string | null) =>
    notices.some((n) => n.notice_id === noticeId && OPEN_COUNTER_NOTICE.includes(n.status));
  const openAppeal = (subject: string, id: string | null) =>
    appeals.find(
      (a) =>
        a.subject === subject &&
        (subject === "strike" ? a.strike_id : a.notice_id) === id &&
        OPEN_APPEAL.includes(a.status)
    );

  function timerLine(n: CounterNotice) {
    if (n.status === "received") return t("cc.cn.received", { date: date(n.received_at) });
    if (n.status === "forwarded")
      return t("cc.cn.forwarded", {
        date: date(n.sent_to_claimant_at),
        from: date(n.restore_earliest_at),
        to: date(n.restore_latest_at),
      });
    if (n.status === "suit_reported") return t("cc.cn.suit_reported", { date: date(n.suit_reported_at) });
    if (n.status === "restored") return t("cc.cn.restored", { date: date(n.restored_at) });
    if (n.status === "rejected") {
      const reason = n.rejected_reason ?? "";
      return t("cc.cn.rejected", { reason: t(REASON_KEYS[reason as keyof typeof REASON_KEYS] ?? "cc.reason.other") });
    }
    if (n.status === "closed") return t("cc.cn.closed");
    return "";
  }

  const showBox = (subject: "strike" | "removal", id: string) => {
    setBox({ subject, subject_id: id });
    setText("");
    setError(null);
  };

  async function send() {
    if (!box) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/copyright-appeal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: box.subject, subject_id: box.subject_id, message: text }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok && d.ok) {
      setBox(null);
      setText("");
      setMessage(t("cc.sent"));
      await load();
      return;
    }
    setError(t("cc.failed", { error: friendlyError(t, d.error, { status: res.status }) }));
  }

  const boxFor = (subject: "strike" | "removal", id: string) =>
    box?.subject === subject && box.subject_id === id && (
      <div style={{ marginTop: 8 }}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={3000}
          placeholder={t("cc.placeholder")}
        />
        {error && <p className="tiny" style={{ color: "#b5471f" }}>{error}</p>}
        <div className="row" style={{ gap: 8, marginTop: 6 }}>
          <Button variant="primary" size="small" disabled={busy || text.trim().length < 10} onClick={send}>
            {busy ? t("common.saving") : t("cc.send")}
          </Button>
          <Button
            size="small"
            onClick={() => {
              setBox(null);
              setError(null);
            }}
          >
            {t("common.cancel")}
          </Button>
        </div>
      </div>
    );

  return (
    <>
      <p className="label" style={{ fontWeight: 500, margin: "14px 0 8px" }}>{t("cc.title")}</p>
      {message && <p className="tiny" style={{ color: "var(--accent-link)", marginBottom: 8 }}>{message}</p>}
      {!loaded && <p className="muted">{t("common.loading")}</p>}
      {loaded && states.length === 0 && strikes.length === 0 && <p className="muted">{t("cc.none")}</p>}

      {states.map((st) => {
        const notice = st.state === "removed" ? newestNotice(st.notice_id) : undefined;
        return (
          <div className="card" key={`${st.target_type}:${st.target_id}`}>
            <p style={{ fontWeight: 500, margin: "0 0 2px" }}>
              {t(STATE_KEYS[st.state as keyof typeof STATE_KEYS] ?? "cc.state.under_review")}
            </p>
            <p className="tiny" style={{ margin: "0 0 6px" }}>{t("cc.since", { date: date(st.changed_at) })}</p>
            {st.state === "removed" && (
              <>
                <p className="tiny" style={{ margin: "0 0 6px" }}>
                  {t("cc.appealUntil", { date: utcDate(monthsLater(st.changed_at, windowMonths)) })}
                </p>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  {st.notice_id && !hasOpenNotice(st.notice_id) && (
                    <a className="btn small" href={`/copyright/counter-notice?notice=${encodeURIComponent(st.notice_id)}`}>
                      {t("cc.sendCounter")}
                    </a>
                  )}
                  {st.notice_id && !openAppeal("removal", st.notice_id) && box?.subject_id !== st.notice_id && (
                    <Button size="small" onClick={() => showBox("removal", st.notice_id as string)}>
                      {t("cc.appealRemoval")}
                    </Button>
                  )}
                </div>
                {st.notice_id && boxFor("removal", st.notice_id)}
                {notice && <p className="tiny" style={{ margin: "6px 0 0" }}>{timerLine(notice)}</p>}
              </>
            )}
          </div>
        );
      })}

      {strikes.map((s) => (
        <div className="card" key={s.id}>
          <p style={{ fontWeight: 500, margin: "0 0 2px" }}>{t("cc.strike", { date: date(s.created_at) })}</p>
          <p className="tiny" style={{ margin: "0 0 6px" }}>
            {t("cc.appealUntil", { date: utcDate(monthsLater(s.created_at, windowMonths)) })}
          </p>
          {!openAppeal("strike", s.id) && box?.subject_id !== s.id && (
            <Button size="small" onClick={() => showBox("strike", s.id)}>{t("cc.appealStrike")}</Button>
          )}
          {boxFor("strike", s.id)}
        </div>
      ))}

      {appeals.length > 0 && (
        <>
          <p className="label" style={{ fontWeight: 500, margin: "14px 0 8px" }}>{t("cc.yourAppeals")}</p>
          {appeals.map((a) => (
            <div className="card" key={a.id}>
              <p style={{ margin: "0 0 2px", fontWeight: 500 }}>
                {t(APPEAL_STATUS_KEYS[a.status as keyof typeof APPEAL_STATUS_KEYS] ?? "appeal.status.open")}{" "}
                <span className="tiny">· {date(a.created_at)}</span>
              </p>
              <p className="tiny" style={{ margin: 0 }}>{a.message}</p>
              {a.decision_note && a.status !== "open" && (
                <p className="tiny" style={{ margin: "4px 0 0" }}>{t("appeal.note", { note: a.decision_note })}</p>
              )}
            </div>
          ))}
        </>
      )}
    </>
  );
}
