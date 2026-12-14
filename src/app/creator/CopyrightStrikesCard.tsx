"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { creatorLocked } from "@/lib/creator-lock";

interface QueueRow { user_id: string; name: string; active_strikes: number; strike_limit: number; last_strike_at: string | null }
interface StrikeRow { id: string; notice_id: string | null; created_at: string; cleared_at: string | null; cleared_reason: string | null }

const REASON_CODES = ["counter_notice_restore", "appeal_overturned", "notice_withdrawn", "staff_error"] as const;
const REASON_KEYS = {
  counter_notice_restore: "creator.strikes.reason.counter_notice_restore",
  appeal_overturned: "creator.strikes.reason.appeal_overturned",
  notice_withdrawn: "creator.strikes.reason.notice_withdrawn",
  staff_error: "creator.strikes.reason.staff_error",
} as const;

// Members who reached the copyright strike limit, their strikes, and the buttons
// that give or clear a strike or close an account. All checks are server-side.
// In the Watcher panel (forWatcher) the card can give and clear strikes but not close accounts.
export function CopyrightStrikesCard({ forWatcher = false }: { forWatcher?: boolean }) {
  const { t, lang } = useLanguage();
  const [queue, setQueue] = useState<QueueRow[] | null>(null);
  const [strikes, setStrikes] = useState<Record<string, StrikeRow[]>>({});
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [memberId, setMemberId] = useState("");
  const [noticeId, setNoticeId] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc("copyright_strike_queue");
    if (error) await creatorLocked(error.message);
    else setQueue((data ?? []) as QueueRow[]);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const loadMember = useCallback(async (userId: string) => {
    const { data, error } = await createClient().rpc("list_copyright_strikes", { p_user: userId });
    if (!error) setStrikes((all) => ({ ...all, [userId]: (data ?? []) as StrikeRow[] }));
  }, []);

  async function send(body: Record<string, unknown>) {
    // The "also block" box counts for ONE close only: it is cleared as soon as a close is sent, so
    // it can never carry over to the next member (BL-26).
    if (body.action === "close") setAlsoBlock(false);
    setBusy(true);
    setNote(null);
    const res = await fetch("/api/moderation/copyright-strikes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = (await res.json().catch(() => ({}))) as { error?: string; block_failed?: boolean };
    setBusy(false);
    if (!res.ok) {
      if (await creatorLocked(d.error, res.status)) return;
      setNote({ text: t("creator.strikes.failed", { error: d.error || String(res.status) }), ok: false });
      return;
    }
    if (d.block_failed) {
      setNote({ text: t("creator.strikes.blockFailed"), ok: false });
    } else {
      setNote({ text: t("creator.strikes.saved"), ok: true });
    }
    await load();
    if (openFor) await loadMember(openFor);
  }

  const reasonText = (code: string | null) =>
    code && code in REASON_KEYS ? t(REASON_KEYS[code as keyof typeof REASON_KEYS]) : code ?? "";

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("creator.strikes.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{forWatcher ? t("staff.strikes.watcherHelp") : t("creator.strikes.help")}</p>

      {!forWatcher && <label className="row" style={{ gap: 8, marginBottom: 10, alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" checked={alsoBlock} onChange={(e) => setAlsoBlock(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
        <span className="tiny">{t("creator.strikes.alsoBlockEmail")}</span>
      </label>}

      {queue !== null && queue.length === 0 && (
        <p className="tiny" style={{ marginBottom: 10 }}>{t("creator.strikes.empty")}</p>
      )}
      {queue?.map((m) => (
        <div key={m.user_id} style={{ borderTop: "1px solid var(--border)", padding: "8px 0" }}>
          <div className="row between wrap" style={{ gap: 8 }}>
            <div>
              <p style={{ fontWeight: 500, margin: 0 }}>{m.name}</p>
              <p className="tiny" style={{ margin: 0 }}>{t("creator.strikes.count", { count: m.active_strikes, limit: m.strike_limit })}</p>
            </div>
            <div className="row wrap" style={{ gap: 6 }}>
              <Button size="small" onClick={() => {
                const next = openFor === m.user_id ? null : m.user_id;
                setOpenFor(next);
                if (next) loadMember(next);
              }}>{t("creator.strikes.show")}</Button>
              {!forWatcher && (
                <Button size="small" variant="danger" disabled={busy} onClick={() => {
                  if (!window.confirm(t("creator.strikes.closeConfirm") + (alsoBlock ? " " + t("creator.strikes.closeConfirmBlock") : ""))) return;
                  send({ action: "close", user_id: m.user_id, reason: "repeat_infringer", block_email: alsoBlock });
                }}>{t("creator.strikes.close")}</Button>
              )}
            </div>
          </div>
          {openFor === m.user_id && (
            <div style={{ marginTop: 8 }}>
              {(strikes[m.user_id] ?? []).map((s) => (
                <div key={s.id} style={{ padding: "6px 0", borderTop: "1px solid var(--border)" }}>
                  <p className="tiny" style={{ margin: 0 }}>
                    {new Date(s.created_at).toLocaleDateString(lang)}
                    {s.notice_id ? ` · ${s.notice_id}` : ""}
                  </p>
                  {s.cleared_at ? (
                    <p className="tiny" style={{ margin: 0 }}>{t("creator.strikes.cleared", { reason: reasonText(s.cleared_reason) })}</p>
                  ) : (
                    <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                      <select
                        style={{ width: 240 }}
                        aria-label={t("creator.strikes.clear")}
                        value={reasons[s.id] ?? REASON_CODES[0]}
                        onChange={(e) => setReasons({ ...reasons, [s.id]: e.target.value })}
                      >
                        {REASON_CODES.map((code) => <option key={code} value={code}>{t(REASON_KEYS[code])}</option>)}
                      </select>
                      <Button
                        size="small"
                        disabled={busy}
                        onClick={() => send({ action: "clear", strike_id: s.id, reason: reasons[s.id] ?? REASON_CODES[0] })}
                      >{t("creator.strikes.clear")}</Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <label className="label" htmlFor="strike-member">{t("creator.strikes.memberId")}</label>
        <input id="strike-member" value={memberId} onChange={(e) => setMemberId(e.target.value)} autoComplete="off" />
        <label className="label" htmlFor="strike-notice" style={{ marginTop: 8 }}>{t("creator.strikes.noticeId")}</label>
        <input id="strike-notice" value={noticeId} onChange={(e) => setNoticeId(e.target.value)} autoComplete="off" />
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <Button
            size="small"
            variant="primary"
            disabled={busy || memberId.trim() === ""}
            onClick={() => send({ action: "add", user_id: memberId.trim(), notice_id: noticeId.trim() === "" ? null : noticeId.trim() })}
          >{t("creator.strikes.add")}</Button>
          {!forWatcher && (
            <Button
              size="small"
              variant="danger"
              disabled={busy || memberId.trim() === ""}
              onClick={() => {
                if (!window.confirm(t("creator.strikes.closeConfirm") + (alsoBlock ? " " + t("creator.strikes.closeConfirmBlock") : ""))) return;
                send({ action: "close", user_id: memberId.trim(), reason: "deliberate_copying", block_email: alsoBlock });
              }}
            >{t("creator.strikes.closeDeliberate")}</Button>
          )}
        </div>
      </div>

      {note && <p className="tiny" style={{ color: note.ok ? "var(--accent-link)" : "#b5471f", marginTop: 8 }}>{note.text}</p>}
    </div>
  );
}
