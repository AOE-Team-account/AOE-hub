"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRequireAuthPage } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { BackLink } from "@/components/ui/BackLink";
import { friendlyError } from "@/lib/i18n/friendly-error";

export default function CounterNoticePage() {
  return (
    <Suspense fallback={null}>
      <CounterNoticeForm />
    </Suspense>
  );
}

// A member answers a copyright notice about their own removed item with a
// counter-notice (17 U.S.C. 512(g)(3)). The page only collects the fields and
// sends them; the database checks the item, fixes the restore window, and tells
// the Creator without these personal details. Nothing is stored here.
function CounterNoticeForm() {
  const ready = useRequireAuthPage("/");
  const { t, lang } = useLanguage();
  const params = useSearchParams();
  const notice = params.get("notice");
  const [f, setF] = useState({ fullName: "", address: "", phone: "", email: "", material: "", explanation: "", signature: "" });
  const [goodFaith, setGoodFaith] = useState(false);
  const [jurisdiction, setJurisdiction] = useState(false);
  const [acceptsService, setAcceptsService] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ from: string; to: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const date = (x: string) => new Date(x).toLocaleDateString(lang, { year: "numeric", month: "long", day: "numeric" });
  const filled =
    f.fullName.trim() !== "" &&
    f.address.trim() !== "" &&
    f.phone.trim() !== "" &&
    f.email.trim() !== "" &&
    f.material.trim() !== "" &&
    f.signature.trim() !== "" &&
    goodFaith &&
    jurisdiction &&
    acceptsService;

  if (!ready) return null;

  if (!notice) {
    return <p className="muted">{t("cn.missing")}</p>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/counter-notice", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        notice_id: notice,
        full_name: f.fullName,
        postal_address: f.address,
        phone: f.phone,
        email: f.email,
        material_description: f.material,
        explanation: f.explanation,
        good_faith: goodFaith,
        jurisdiction,
        accepts_service: acceptsService,
        signature: f.signature,
      }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok && d.ok) {
      setSent({ from: d.result.restore_earliest_at, to: d.result.restore_latest_at });
      return;
    }
    setError(t("cn.failed", { error: friendlyError(t, d.error, { status: res.status }) }));
  }

  if (sent) {
    return (
      <>
        <BackLink href="/appeal" label={t("common.back")} />
        <div className="card">
          <p className="muted">{t("cn.sent", { from: date(sent.from), to: date(sent.to) })}</p>
        </div>
      </>
    );
  }

  return (
    <>
      <BackLink href="/appeal" label={t("common.back")} />
      <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("cn.title")}</p>
      <p className="muted" style={{ marginBottom: 12 }}>{t("cn.intro")}</p>
      <form onSubmit={submit}>
        <label className="field-label" style={{ marginTop: 0 }}>{t("cn.fullName")} {t("common.required")}</label>
        <input value={f.fullName} onChange={set("fullName")} required maxLength={200} autoComplete="name" />
        <label className="field-label">{t("cn.address")} {t("common.required")}</label>
        <textarea value={f.address} onChange={set("address")} required rows={3} maxLength={500} autoComplete="street-address" />
        <label className="field-label">{t("cn.phone")} {t("common.required")}</label>
        <input type="tel" value={f.phone} onChange={set("phone")} required maxLength={40} autoComplete="tel" />
        <label className="field-label">{t("cn.email")} {t("common.required")}</label>
        <input type="email" value={f.email} onChange={set("email")} required maxLength={200} autoComplete="email" />
        <label className="field-label">{t("cn.material")} {t("common.required")}</label>
        <textarea value={f.material} onChange={set("material")} required maxLength={2000} />
        <label className="field-label">{t("cn.explanation")} {t("common.optional")}</label>
        <textarea value={f.explanation} onChange={set("explanation")} maxLength={3000} />
        <label className="check-item" style={{ alignItems: "flex-start", marginTop: 14 }}>
          <input type="checkbox" checked={goodFaith} onChange={(e) => setGoodFaith(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
          <span>{t("cn.goodFaith")}</span>
        </label>
        <label className="check-item" style={{ alignItems: "flex-start" }}>
          <input type="checkbox" checked={jurisdiction} onChange={(e) => setJurisdiction(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
          <span>{t("cn.jurisdiction")}</span>
        </label>
        <label className="check-item" style={{ alignItems: "flex-start" }}>
          <input type="checkbox" checked={acceptsService} onChange={(e) => setAcceptsService(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
          <span>{t("cn.service")}</span>
        </label>
        <label className="field-label">{t("cn.signature")} {t("common.required")}</label>
        <input value={f.signature} onChange={set("signature")} required maxLength={200} />
        {error && <p className="muted" style={{ color: "#b5471f", marginTop: 10 }}>{error}</p>}
        <Button variant="primary" type="submit" style={{ width: "100%", marginTop: 14 }} disabled={busy || !filled}>
          {busy ? t("common.saving") : t("cn.send")}
        </Button>
      </form>
    </>
  );
}
