"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { cleanEmail, isPlausibleEmail } from "@/lib/blocked-emails";
import { creatorLocked } from "@/lib/creator-lock";

interface Row { id: string; email: string; note: string | null; added_at: string }

const PAGE_SIZE = 50;

// The sign-up email block list: see, search, add and remove. Creator only: the page is
// the Creator panel, every call goes to /api/creator/blocked-emails (which re-checks the
// Creator role on the server), and the database lets only the Creator touch the table.
// The list is read one page at a time and searched on the server, so it works past any size.
export function BlockedEmailsCard() {
  const { t, lang } = useLanguage();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [email, setEmail] = useState("");
  const [noteText, setNoteText] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  // Typing in the search box waits a moment, then starts again from page 1.
  useEffect(() => {
    const id = setTimeout(() => {
      setPage(0);
      setQuery(search.trim());
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (query) params.set("q", query);
    const res = await fetch(`/api/creator/blocked-emails?${params}`);
    if (!res.ok) { if (!(await creatorLocked(null, res.status))) setLoadFailed(true); return; }
    setLoadFailed(false);
    const d = (await res.json().catch(() => ({}))) as { items?: Row[]; total?: number };
    setRows(d.items ?? []);
    setTotal(d.total ?? 0);
  }, [page, query]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function call(method: "POST" | "DELETE", body: Record<string, unknown>, okText: string) {
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/creator/blocked-emails", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      if (await creatorLocked(d.error, res.status)) return false;
      const text = d.error === "invalid_email" ? t("creator.block.invalid")
        : d.error === "already_blocked" ? t("creator.block.already")
        : d.error === "note_too_long" ? t("creator.block.noteTooLong")
        : t("creator.block.failed", { error: d.error || String(res.status) });
      setMsg({ text, ok: false });
      return false;
    }
    setMsg({ text: okText, ok: true });
    // BL-35: after deleting the only entry on a later page, go back one page (the page change reloads the list).
    if (method === "DELETE" && page > 0 && rows !== null && rows.length === 1) {
      setPage((p) => Math.max(0, p - 1));
    } else {
      await load();
    }
    return true;
  }

  const typed = cleanEmail(email);
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("creator.block.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{t("creator.block.help")}</p>

      <label className="label" htmlFor="block-search">{t("creator.block.search")}</label>
      <input id="block-search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />

      {loadFailed && <p className="tiny" style={{ color: "#b5471f", marginTop: 10 }}>{t("creator.block.loadFailed")}</p>}
      {rows !== null && rows.length === 0 && (
        <p className="tiny" style={{ marginTop: 10 }}>{t(query ? "creator.block.noMatch" : "creator.block.empty")}</p>
      )}
      {rows?.map((r) => (
        <div key={r.id} className="row between wrap" style={{ gap: 8, borderTop: "1px solid var(--border)", padding: "8px 0", marginTop: 8 }}>
          <div>
            <p style={{ fontWeight: 500, margin: 0, overflowWrap: "anywhere" }}>{r.email}</p>
            <p className="tiny" style={{ margin: 0 }}>
              {new Date(r.added_at).toLocaleDateString(lang)}{r.note ? ` · ${r.note}` : ""}
            </p>
          </div>
          <Button size="small" variant="danger" disabled={busy} onClick={() => {
            if (!window.confirm(t("creator.block.removeConfirm", { email: r.email }))) return;
            call("DELETE", { id: r.id }, t("creator.block.removed"));
          }}>{t("creator.block.remove")}</Button>
        </div>
      ))}

      {total > PAGE_SIZE && (
        <div className="row between wrap" style={{ gap: 8, marginTop: 10 }}>
          <Button size="small" disabled={busy || page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>{t("creator.block.prev")}</Button>
          <span className="tiny">{t("creator.block.pageOf", { page: page + 1, pages: lastPage + 1, total })}</span>
          <Button size="small" disabled={busy || page >= lastPage} onClick={() => setPage((p) => Math.min(lastPage, p + 1))}>{t("creator.block.next")}</Button>
        </div>
      )}

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <label className="label" htmlFor="block-email">{t("creator.block.email")}</label>
        <input id="block-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <label className="label" htmlFor="block-note" style={{ marginTop: 8 }}>{t("creator.block.note")}</label>
        <input id="block-note" value={noteText} maxLength={1000} onChange={(e) => setNoteText(e.target.value)} autoComplete="off" />
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <Button
            size="small"
            variant="primary"
            disabled={busy || !isPlausibleEmail(typed)}
            onClick={async () => {
              if (await call("POST", { email: typed, note: noteText }, t("creator.block.added"))) { setEmail(""); setNoteText(""); }
            }}
          >{t("creator.block.add")}</Button>
        </div>
      </div>

      {msg && <p className="tiny" style={{ color: msg.ok ? "var(--accent-link)" : "#b5471f", marginTop: 8 }}>{msg.text}</p>}
    </div>
  );
}
