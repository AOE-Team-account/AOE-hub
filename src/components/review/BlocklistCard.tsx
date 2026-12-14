"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { creatorLocked } from "@/lib/creator-lock";

type Kind = "file" | "domain" | "url";
interface Entry { kind: Kind; value: string; reason: string; createdAt: string }

// The block list of banned files and links (migration 35), for Watchers and the Creator.
// The lists are read with the reviewer's own session (row-level security lets only a Watcher
// after two-step sign-in, or the unlocked Creator, see them) and every change goes through a
// database function that checks the role again and writes the activity log.
export function BlocklistCard() {
  const { t, lang } = useLanguage();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [kind, setKind] = useState<Kind>("domain");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const [files, links] = await Promise.all([
      supabase.from("blocked_file_hashes").select("sha256, reason, created_at").order("created_at", { ascending: false }).limit(200),
      supabase.from("blocked_links").select("pattern, kind, reason, created_at").order("created_at", { ascending: false }).limit(200),
    ]);
    const list: Entry[] = [
      ...((links.data ?? []) as { pattern: string; kind: Kind; reason: string; created_at: string }[]).map((r) => ({ kind: r.kind, value: r.pattern, reason: r.reason, createdAt: r.created_at })),
      ...((files.data ?? []) as { sha256: string; reason: string; created_at: string }[]).map((r) => ({ kind: "file" as const, value: r.sha256, reason: r.reason, createdAt: r.created_at })),
    ];
    setEntries(list);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function add() {
    setBusy(true);
    setMsg(null);
    const { error } = await createClient().rpc("add_blocklist_entry", { p_kind: kind, p_value: value.trim(), p_reason: reason.trim() });
    setBusy(false);
    if (error) {
      const m = error.message;
      if (await creatorLocked(m)) return;
      setMsg({ ok: false, text: /fingerprint/i.test(m) ? t("blocklist.badHash") : /web address/i.test(m) ? t("blocklist.badLink") : /reason/i.test(m) ? t("blocklist.needReason") : friendlyError(t, m) });
      return;
    }
    setValue("");
    setReason("");
    setMsg({ ok: true, text: t("blocklist.added") });
    await load();
  }

  async function remove(e: Entry) {
    if (!window.confirm(t("blocklist.removeConfirm", { value: e.value }))) return;
    setBusy(true);
    setMsg(null);
    const { error } = await createClient().rpc("remove_blocklist_entry", { p_kind: e.kind, p_value: e.value });
    setBusy(false);
    if (error) {
      if (await creatorLocked(error.message)) return;
      return setMsg({ ok: false, text: friendlyError(t, error.message) });
    }
    setMsg({ ok: true, text: t("blocklist.removed") });
    await load();
  }

  const KIND_LABEL: Record<Kind, string> = { file: t("blocklist.kind.file"), domain: t("blocklist.kind.domain"), url: t("blocklist.kind.url") };

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("blocklist.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{t("blocklist.help")}</p>

      {entries !== null && entries.length === 0 && <p className="tiny">{t("blocklist.empty")}</p>}
      {entries?.map((e) => (
        <div key={`${e.kind}:${e.value}`} className="row between wrap" style={{ gap: 8, borderTop: "1px solid var(--border)", padding: "8px 0", marginTop: 8 }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontWeight: 500, margin: 0, overflowWrap: "anywhere" }}>{e.value}</p>
            <p className="tiny" style={{ margin: 0 }}>{KIND_LABEL[e.kind]} · {new Date(e.createdAt).toLocaleDateString(lang)} · {e.reason}</p>
          </div>
          <Button size="small" variant="danger" disabled={busy} onClick={() => remove(e)}>{t("blocklist.remove")}</Button>
        </div>
      ))}

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <label className="label" htmlFor="blocklist-kind">{t("blocklist.kindLabel")}</label>
        <select id="blocklist-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          <option value="domain">{KIND_LABEL.domain}</option>
          <option value="url">{KIND_LABEL.url}</option>
          <option value="file">{KIND_LABEL.file}</option>
        </select>
        <label className="label" htmlFor="blocklist-value" style={{ marginTop: 8 }}>{t(kind === "file" ? "blocklist.valueFile" : kind === "domain" ? "blocklist.valueDomain" : "blocklist.valueUrl")}</label>
        <input id="blocklist-value" value={value} maxLength={300} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
        <label className="label" htmlFor="blocklist-reason" style={{ marginTop: 8 }}>{t("blocklist.reason")}</label>
        <input id="blocklist-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <Button size="small" variant="primary" disabled={busy || !value.trim() || reason.trim().length < 3} onClick={add}>{t("blocklist.add")}</Button>
        </div>
      </div>

      {msg && <p className="tiny" style={{ color: msg.ok ? "var(--accent-link)" : "#b5471f", marginTop: 8 }}>{msg.text}</p>}
    </div>
  );
}
