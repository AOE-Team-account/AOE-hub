"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { reasonText } from "@/lib/i18n/reasons";
import type { UiKey } from "@/lib/i18n/strings";

interface Account { user_id: string; user_name: string; account_status: string }
interface HistoryEvent {
  kind: "warning" | "restriction" | "history";
  action: string;
  at: string | null;
  level?: string | null;
  reason?: string | null;
  reason_code?: string | null;
  role?: string | null;
  note?: string | null;
  status?: string | null;
  ends_at?: string | null;
  ended_at?: string | null;
  undid_action?: string | null;
  archived?: boolean;
}
interface History {
  warnings: { red: number; yellow: number; green: number } | null;
  events: HistoryEvent[];
}

const ACTIONS: Record<string, UiKey> = {
  warning: "modHistory.warning",
  restriction: "modHistory.restriction",
  warn: "modHistory.warning",
  restrict: "creator.action.restrict",
  suspend: "creator.action.suspend",
  "lift-suspension": "modHistory.lifted",
  "restriction-cleared": "creator.action.restrictionCleared",
  "remove-warning": "modHistory.removed",
  "delete-account": "creator.action.deleteAccount",
  "restore-account": "creator.action.restoreAccount",
  "report-to-creator": "creator.action.reportToCreator",
  "dismiss-referral": "creator.action.dismissReferral",
  "appeal-decided": "creator.action.appealDecided",
  undo: "modHistory.undo",
};
const STATUS: Record<string, UiKey> = {
  active: "modHistory.active",
  ended: "modHistory.ended",
  removed: "modHistory.removed",
  recorded: "modHistory.recorded",
};
const LEVEL: Record<string, UiKey> = { green: "modHistory.green", yellow: "modHistory.yellow", red: "modHistory.red" };
const ROLE: Record<string, UiKey> = { creator: "notice.tier.creator", watcher: "notice.tier.watcher", deacon: "notice.tier.deacon" };
const ACCOUNT: Record<string, UiKey> = { active: "staff.status.active", suspended: "staff.status.suspended", deleted: "staff.status.deleted" };

function normalizeHistoryText(text: string): string {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase().replace(/[.。!！?？]+$/u, "").trim();
}

function HistoryNote({ note, heading, actionLabel }: { note: string; heading: string; actionLabel: string }) {
  const normalized = normalizeHistoryText(note);
  if (normalized === normalizeHistoryText(heading) || normalized === normalizeHistoryText(actionLabel)) return null;
  return <div className="tiny">{note}</div>;
}

// Read-only moderation history for the Creator, Watchers and Deacons.
// The database checks the viewer's role on every read. This view changes nothing.
export function ModerationHistoryCard() {
  const { t, lang } = useLanguage();
  const [query, setQuery] = useState("");
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [selected, setSelected] = useState<Account | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const searchSeq = useRef(0);
  const historySeq = useRef(0);

  async function search(q: string) {
    const seq = ++searchSeq.current;
    setBusy(true);
    setError(false);
    const { data, error: err } = await createClient().rpc("staff_find_moderation_accounts", { p_query: q });
    if (seq !== searchSeq.current) return;
    setBusy(false);
    if (err) { setAccounts(null); setError(true); return; }
    setAccounts((data ?? []) as Account[]);
  }

  async function open(account: Account) {
    const seq = ++historySeq.current;
    setSelected(account);
    setHistory(null);
    setError(false);
    const { data, error: err } = await createClient().rpc("staff_moderation_history", { p_user_id: account.user_id });
    if (seq !== historySeq.current) return;
    if (err) { setError(true); return; }
    setHistory(data as History);
  }

  const date = (v: string | null | undefined) => {
    if (!v) return "";
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
  };
  const label = (action: string | null | undefined) => t((action && ACTIONS[action]) || "modHistory.other");

  return (
    <details
      className="card"
      style={{ marginTop: 16 }}
      onToggle={(e) => {
        if (e.currentTarget.open && accounts === null && !busy) void search(query);
      }}
    >
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>{t("modHistory.title")}</summary>
      <p className="tiny muted">{t("modHistory.intro")}</p>
      <form className="row wrap" style={{ gap: 8, alignItems: "end" }} onSubmit={(e) => { e.preventDefault(); void search(query); }}>
        <label style={{ flex: "1 1 220px" }}>
          <span className="tiny" style={{ display: "block" }}>{t("modHistory.searchLabel")}</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={120} style={{ width: "100%" }} />
        </label>
        <button type="submit" className="btn">{t("modHistory.search")}</button>
      </form>

      {error && <p role="alert" className="tiny">{t("modHistory.error")}</p>}
      {busy && <p role="status" className="tiny">{t("common.loading")}</p>}
      {accounts && !busy && (
        accounts.length === 0 ? <p className="tiny">{t("modHistory.noAccounts")}</p> : (
          <ul style={{ listStyle: "none", padding: 0, display: "flex", flexWrap: "wrap", gap: 8, marginBlock: 12 }}>
            {accounts.map((a) => (
              <li key={a.user_id}>
                <button type="button" className={selected?.user_id === a.user_id ? "btn primary" : "btn"} aria-pressed={selected?.user_id === a.user_id} onClick={() => void open(a)}>
                  {a.user_name || t("staff.member")}{ACCOUNT[a.account_status] ? " · " + t(ACCOUNT[a.account_status]) : ""}
                </button>
              </li>
            ))}
          </ul>
        )
      )}

      {selected && (
        <section aria-live="polite">
          <h3 style={{ marginBlock: "12px 4px" }}>{selected.user_name || t("staff.member")}</h3>
          {!history ? (!error && <p className="tiny">{t("common.loading")}</p>) : (
            <>
              {history.warnings && (
                <p className="tiny">{t("modHistory.counts", { red: history.warnings.red, yellow: history.warnings.yellow, green: history.warnings.green })}</p>
              )}
              {history.events.length === 0 ? <p className="tiny">{t("modHistory.empty")}</p> : (
                <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
                  {history.events.map((e, i) => (
                    <li key={i} style={{ borderTop: "1px solid var(--line, #e3e0d8)", paddingBlock: 10, overflowWrap: "anywhere" }}>
                      <div style={{ fontWeight: 600 }}>
                        {label(e.action)}
                        {e.level && LEVEL[e.level] ? " · " + t(LEVEL[e.level]) : ""}
                        {e.status && STATUS[e.status] ? " · " + t(STATUS[e.status]) : ""}
                      </div>
                      <div className="tiny muted">
                        {[date(e.at), e.role && ROLE[e.role] ? t(ROLE[e.role]) : "", e.archived ? t("modHistory.archived") : ""].filter(Boolean).join(" · ")}
                      </div>
                      {(e.reason || e.reason_code) && <div className="tiny">{e.reason_code ? reasonText(t, e.reason_code, e.reason ?? e.reason_code) : e.reason}</div>}
                      {e.undid_action && <div className="tiny">{label(e.undid_action)}</div>}
                      {e.note && (
                        <HistoryNote
                          note={e.note === "restriction cleared on unsuspend" ? t("creator.action.restrictionCleared") : e.note}
                          actionLabel={label(e.action)}
                          heading={label(e.action) + (e.level && LEVEL[e.level] ? " · " + t(LEVEL[e.level]) : "") + (e.status && STATUS[e.status] ? " · " + t(STATUS[e.status]) : "")}
                        />
                      )}
                      {e.ended_at ? <div className="tiny">{t("modHistory.endedAt", { date: date(e.ended_at) })}</div>
                        : e.ends_at ? <div className="tiny">{t("modHistory.ends", { date: date(e.ends_at) })}</div> : null}
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </section>
      )}
    </details>
  );
}
