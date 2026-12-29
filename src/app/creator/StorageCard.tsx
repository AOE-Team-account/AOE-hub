"use client";

import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { creatorLocked } from "@/lib/creator-lock";
import { formatBytes } from "@/lib/format";

interface B2State { configured: boolean; limit: number; failed?: boolean; state: State | null }
interface State { bytes: number; objects: number; checked_at: string; level: number }

// How full the main R2 bucket is against Cloudflare's free 10 GB.
export function StorageCard() {
  const { t, lang } = useLanguage();
  const [state, setState] = useState<State | null>(null);
  const [b2, setB2] = useState<B2State | null>(null);
  const [free, setFree] = useState(10e9);
  const [emailOn, setEmailOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (d: { state: State | null; free: number; emailOn: boolean; b2?: B2State }) => { setB2(d.b2 ?? null); setState(d.state); setFree(d.free); setEmailOn(d.emailOn); };
  const load = useCallback(async () => {
    const res = await fetch("/api/creator/storage");
    if (res.ok) apply(await res.json());
    else await creatorLocked(null, res.status);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function checkNow() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/creator/storage", { method: "POST" });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) { apply(d); if (d.b2?.failed) setError(t("creator.storage.failed")); }
    else if (!(await creatorLocked(d.error, res.status))) setError(d.error || t("creator.storage.failed"));
  }

  const pct = state ? Math.min(100, Math.round((state.bytes / free) * 100)) : 0;
  const color = !state ? "var(--accent)" : state.bytes >= 10e9 ? "#b5471f" : state.bytes >= 8e9 ? "#c98a1a" : "var(--accent)";

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("creator.storage.title")}</p>
      <p className="muted" style={{ marginBottom: 10 }}>{t("creator.storage.help")}</p>
      {state ? (
        <>
          <div style={{ height: 10, background: "var(--border)", borderRadius: 6, overflow: "hidden", marginBottom: 6 }}>
            <div style={{ width: `${pct}%`, height: "100%", background: color }} />
          </div>
          <p style={{ margin: "0 0 4px", fontWeight: 500 }}>
            {t("creator.storage.used", { used: formatBytes(state.bytes), free: formatBytes(free), pct })}
          </p>
          <p className="tiny" style={{ marginBottom: 8 }}>
            {t("creator.storage.checked", { objects: state.objects.toLocaleString(lang), when: new Date(state.checked_at).toLocaleString(lang) })}
          </p>
        </>
      ) : (
        <p className="tiny" style={{ marginBottom: 8 }}>{t("creator.storage.never")}</p>
      )}
      {b2 && <B2Usage b2={b2} />}
      <p className="tiny" style={{ marginBottom: 8 }}>{emailOn ? t("creator.storage.emailOn") : t("creator.storage.emailOff")}</p>
      {error && <p className="tiny" style={{ color: "#b5471f", marginBottom: 8 }}>{error}</p>}
      <Button size="small" disabled={busy} onClick={checkNow}>{busy ? t("creator.storage.checking") : t("creator.storage.checkNow")}</Button>
    </div>
  );
}

function B2Usage({ b2 }: { b2: B2State }) {
  const { t, lang } = useLanguage();
  const s = b2.state;
  const pct = s ? Math.min(100, Math.round((s.bytes / b2.limit) * 100)) : 0;
  const color = pct >= 100 ? "#b5471f" : pct >= 80 ? "#c98a1a" : "var(--accent)";
  return (
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginTop: 10 }}>
      <p style={{ fontWeight: 600, margin: "0 0 4px" }}>{t("creator.storage.b2Title")}</p>
      <p className="muted" style={{ marginBottom: 8 }}>{t("creator.storage.b2Help")}</p>
      {!b2.configured ? (
        <p className="tiny" style={{ marginBottom: 8 }}>{t("creator.storage.b2Off")}</p>
      ) : s ? (
        <>
          <div style={{ height: 10, background: "var(--border)", borderRadius: 6, overflow: "hidden", marginBottom: 6 }}>
            <div style={{ width: `${pct}%`, height: "100%", background: color }} />
          </div>
          <p style={{ margin: "0 0 4px", fontWeight: 500 }}>{t("creator.storage.b2Used", { used: formatBytes(s.bytes), limit: formatBytes(b2.limit), pct })}</p>
          <p className="tiny" style={{ marginBottom: 8 }}>{t("creator.storage.checked", { objects: s.objects.toLocaleString(lang), when: new Date(s.checked_at).toLocaleString(lang) })}</p>
        </>
      ) : (
        <p className="tiny" style={{ marginBottom: 8 }}>{t("creator.storage.never")}</p>
      )}
    </div>
  );
}
