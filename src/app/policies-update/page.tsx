"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth, useRequireAuthPage } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { rich } from "@/lib/i18n/rich";
import { Button } from "@/components/ui/Button";
import { DigestOptIn } from "@/components/ui/DigestOptIn";
import { DigestCountries } from "@/components/ui/DigestCountries";
import { DIGEST_OPT_IN_DEFAULT } from "@/lib/digest/config";
import { POLICY_NAME_KEYS, isPolicySlug, type PolicySlug } from "@/lib/policies/slugs";

interface Pending { kind: string; version: string }

// Policy item 1: the database lists only the Terms and the Copyright Policy, and only after a
// material change (pending_terms). Agreeing saves ONE record for both through the server
// (POST /api/consent). The Privacy Policy is shown, not agreed to.
const slugFor = (kind: string): PolicySlug | null => (isPolicySlug(kind) ? kind : null);

export default function PoliciesUpdatePage() {
  const { t, lang } = useLanguage();
  const { signOut, consumePendingReturn } = useAuth();
  const router = useRouter();
  const ready = useRequireAuthPage("/");
  const [pending, setPending] = useState<Pending[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [digest, setDigest] = useState(DIGEST_OPT_IN_DEFAULT);
  const [digestCountries, setDigestCountries] = useState<string[]>([]);
  // DG-1: the box shows the member's SAVED choice. It starts from DIGEST_OPT_IN_DEFAULT (false: unticked opt-in), and
  // is ticked only if the saved choice is on, which happens only when the member chose it themselves.
  // "Touched" = the member changed the box or the countries on this page. Only then is it saved, so an untouched box
  // never overwrites anything (and a parent's off from the email link is not cleared by just agreeing to the policies).
  const digestTouched = useRef(false);
  const [digestParentOff, setDigestParentOff] = useState<string | null>(null);
  // Existing members who have not seen the weekly email notice are brought here too (even with no policy change).
  const [noticePending, setNoticePending] = useState<boolean | null>(null);

  useEffect(() => {
    if (!ready) return;
    fetch("/api/digest/preferences", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { opt_in?: boolean; countries?: string[]; parent_off_at?: string | null; notice_seen?: boolean } | null) => {
        if (!d || digestTouched.current) return;
        setDigest(d.opt_in === true);
        setDigestCountries(Array.isArray(d.countries) ? d.countries : []);
        setDigestParentOff(d.parent_off_at ?? null);
        setNoticePending(d.notice_seen !== true);
      })
      .catch(() => setNoticePending(false));
  }, [ready]);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!ready) return;
    createClient().rpc("pending_terms", { p_scope: "hub" }).then(({ data }) => setPending((data as Pending[] | null) ?? []));
  }, [ready]);

  // Nothing waiting (for example they opened this page by hand): go on to the hub.
  useEffect(() => {
    if (pending && pending.length === 0 && noticePending === false) router.replace("/experience");
  }, [pending, noticePending, router]);

  async function saveDigestNotice() {
    await fetch("/api/digest/preferences", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(digestTouched.current ? { opt_in: digest, countries: digestCountries, notice_seen: true } : { notice_seen: true }),
    }).catch(() => null);
  }

  async function continueNoticeOnly() {
    setBusy(true);
    await saveDigestNotice();
    router.replace(consumePendingReturn());
  }

  async function agree() {
    if (!pending) return;
    const terms = pending.find((p) => p.kind === "terms");
    const copyright = pending.find((p) => p.kind === "copyright");
    if (!terms || !copyright) { setError(true); return; }
    setBusy(true);
    setError(false);
    const res = await fetch("/api/consent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ terms_version: terms.version, copyright_version: copyright.version, ui_language: lang }),
    }).catch(() => null);
    if (!res || !res.ok) {
      // A newer version was published while the page was open: show the new list.
      if (res?.status === 409) {
        const { data } = await createClient().rpc("pending_terms", { p_scope: "hub" });
        setPending((data as Pending[] | null) ?? []);
      }
      setError(true);
      setBusy(false);
      return;
    }
    await saveDigestNotice();
    router.replace(consumePendingReturn());
  }

  if (!ready || !pending || noticePending === null || (pending.length === 0 && !noticePending)) return null;
  if (pending.length === 0) {
    // Only the weekly email notice: no policy to agree to.
    return (
      <div className="card">
        <p role="heading" aria-level={1} className="title" style={{ marginTop: 0 }}>{t("digest.notice.title")}</p>
        <p className="muted">{t("digest.notice.body")}</p>
        <DigestCountries value={digestCountries} onChange={(v) => { setDigestCountries(v); digestTouched.current = true; }} />
        <DigestOptIn checked={digest} onChecked={(v) => { setDigest(v); digestTouched.current = true; }} parentOffAt={digestParentOff} labelKey="digest.optInLabel" />
        <Button variant="primary" style={{ marginTop: 14 }} onClick={continueNoticeOnly} disabled={busy}>{busy ? t("common.saving") : t("common.continue")}</Button>
      </div>
    );
  }
  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 6 }}>{t("policyUpdate.title")}</p>
      <div className="card">
        <p className="muted" style={{ marginTop: 0 }}>{t("policyUpdate.body")}</p>
        <p className="tiny">{t("policyUpdate.summary")}</p>
        <ul style={{ paddingLeft: 18 }}>
          {pending.filter((p) => slugFor(p.kind)).map((p) => {
            const slug = slugFor(p.kind);
            return (
              <li key={p.kind + p.version} style={{ margin: "6px 0" }}>
                {slug ? (
                  <Link href={`/policy/${slug}`} target="_blank" style={{ color: "var(--accent-link)" }}>{t(POLICY_NAME_KEYS[slug])}</Link>
                ) : p.kind}
                {" "}<span className="tiny">({t("policyUpdate.version", { version: p.version })})</span>
              </li>
            );
          })}
        </ul>
        <label className="row" style={{ gap: 8, marginTop: 14, alignItems: "flex-start", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            style={{ width: "auto", marginTop: 3 }}
          />
          <span className="tiny">
            {rich(t("policyUpdate.consentBox"), {
              t: (c) => <Link href="/policy/terms" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
              y: (c) => <Link href="/policy/copyright" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
            })}
          </span>
        </label>
        <p className="tiny" style={{ margin: "12px 0 0" }}>{t("digest.notice.body")}</p>
        <DigestCountries value={digestCountries} onChange={(v) => { setDigestCountries(v); digestTouched.current = true; }} />
        <DigestOptIn checked={digest} onChecked={(v) => { setDigest(v); digestTouched.current = true; }} parentOffAt={digestParentOff} labelKey="digest.optInLabel" />
        <p className="tiny" style={{ margin: "8px 0 0" }}>
          {rich(t("policyUpdate.privacyNotice"), {
            p: (c) => <Link href="/policy/privacy" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
          })}
        </p>
        {error && <p className="muted" style={{ color: "#b5471f" }}>{t("policyUpdate.error")}</p>}
        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          <Button variant="primary" onClick={agree} disabled={busy || !agreed}>{busy ? t("common.saving") : t("policyUpdate.agree")}</Button>
          <Button onClick={() => signOut()}>{t("common.signOut")}</Button>
        </div>
        <p className="tiny" style={{ marginTop: 12 }}>
          {t("policyUpdate.decline")}{" "}
          <Link href="/settings" style={{ color: "var(--accent-link)" }}>{t("policyUpdate.settings")}</Link>
        </p>
      </div>
    </>
  );
}
