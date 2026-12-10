"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { isPlausibleEmail, normalizeEmail } from "@/lib/blocked-emails";

interface Row { id: string; email: string; note: string | null; added_at: string }

// The sign-up email block list: see, search, add and remove. Creator only: the page is
// the Creator panel, every call goes to /api/creator/blocked-emails (which re-checks the
// Creator role on the server), and the database lets only the Creator touch the table.
export function BlockedEmailsCard() {
  const { t, lang } = useLanguage();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [search, setSearch] = useState("");
  const [email, setEmail] = useState("");
  const [noteText, setNoteText] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/creator/blocked-emails");
    if (!res.ok) { setLoadFailed(true); return; }
    setLoadFailed(false);
    const d = (await res.json().catch(() => ({}))) as { items?: Row[] };
    setRows(d.items ?? []);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!rows) return [];
    return q ? rows.filter((r) => r.email.includes(q) || (r.note ?? "").toLowerCase().includes(q)) : rows;
  }, [rows, search]);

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
      const text = d.error === "invalid_email" ? t("creator.block.invalid")
        : d.error === "already_blocked" ? t("creator.block.already")
        : t("creator.block.failed", { error: d.error || String(res.status) });
      setMsg({ text, ok: false });
      return false;
    }
    setMsg({ text: okText, ok: true });
    await load();
    return true;
  }

  const normalized = normalizeEmail(email);

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("creator.block.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{t("creator.block.help")}</p>

      <label className="label" htmlFor="block-search">{t("creator.block.search")}</label>
      <input id="block-search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />

      {loadFailed && <p className="tiny" style={{ color: "#b5471f", marginTop: 10 }}>{t("creator.block.loadFailed")}</p>}
      {rows !== null && shown.length === 0 && (
        <p className="tiny" style={{ marginTop: 10 }}>{t(rows.length === 0 ? "creator.block.empty" : "creator.block.noMatch")}</p>
      )}
      {shown.map((r) => (
        <div key={r.id} className="row between wrap" style={{ gap: 8, borderTop: "1px solid var(--border)", padding: "8px 0", marginTop: 8 }}>
          <div>
            <p style={{ fontWeight: 500, margin: 0, overflowWrap: "anywhere" }}>{r.email}</p>
            <p className="tiny" style={{ margin: 0 }}>
              {new Date(r.added_at).toLocaleDateString(lang)}{r.note ? ` · ${r.note}` : ""}
            </p>
          </div>
          <Button size="small" variant="danger" disabled={busy} onClick={() => {
            if (!window.confirm(t("creator.block.removeConfirm", { email: r.email }))) return;
            call("DELETE", { email: r.email }, t("creator.block.removed"));
          }}>{t("creator.block.remove")}</Button>
        </div>
      ))}

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <label className="label" htmlFor="block-email">{t("creator.block.email")}</label>
        <input id="block-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        <label className="label" htmlFor="block-note" style={{ marginTop: 8 }}>{t("creator.block.note")}</label>
        <input id="block-note" value={noteText} maxLength={1000} onChange={(e) => setNoteText(e.target.value)} autoComplete="off" />
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <Button
            size="small"
            variant="primary"
            disabled={busy || !isPlausibleEmail(normalized)}
            onClick={async () => {
              if (await call("POST", { email: normalized, note: noteText }, t("creator.block.added"))) { setEmail(""); setNoteText(""); }
            }}
          >{t("creator.block.add")}</Button>
        </div>
      </div>

      {msg && <p className="tiny" style={{ color: msg.ok ? "var(--accent-link)" : "#b5471f", marginTop: 8 }}>{msg.text}</p>}
    </div>
  );
}
