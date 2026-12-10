"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/Button";
import { useTurnstile } from "@/components/ui/Turnstile";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { useLanguage } from "@/contexts/LanguageContext";
import { rich } from "@/lib/i18n/rich";
import { MAX_BIRTH_YEARS_BACK } from "@/lib/birth-year-range.js";
import { isEmailBlockedMessage } from "@/lib/blocked-emails";
import { DigestOptIn } from "@/components/ui/DigestOptIn";
import { DIGEST_OPT_IN_DEFAULT } from "@/lib/digest/config";
import { clearBlockedUnknownReason, storeBlockedUnknownReason } from "@/lib/geo/blocked-reason";

export default function SignupPage() {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  // The weekly email box starts as DIGEST_OPT_IN_DEFAULT says (empty today). Its country is a separate, optional pick.
  const [digest, setDigest] = useState(DIGEST_OPT_IN_DEFAULT);
  const [digestCountry, setDigestCountry] = useState("");
  // Both start blank (placeholder only). The year list runs from this year back 120 years.
  const [birthMonth, setBirthMonth] = useState("");
  const [birthYear, setBirthYear] = useState("");
  const months = useMemo(() => Array.from({ length: 12 }, (_, i) => {
    try { return new Date(2000, i, 1).toLocaleString(lang, { month: "long" }); } catch { return String(i + 1); }
  }), [lang]);
  const years = useMemo(() => {
    const now = new Date().getFullYear();
    return Array.from({ length: MAX_BIRTH_YEARS_BACK + 1 }, (_, i) => now - i);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [needsEmailConfirmation, setNeedsEmailConfirmation] = useState(false);
  const ts = useTurnstile();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // One tick covers agreement to the Terms and Copyright Policy.
    if (!agreed || !birthMonth || !birthYear) return;
    // Every new attempt starts clean: an old cannot-tell flag must not outlive it.
    clearBlockedUnknownReason();
    setError(null);
    setLoading(true);
    // Neutral age screen first. The server answers yes/no (and remembers a "no" in a
    // cookie); the same date is checked again when the account is created.
    let ageOk = false;
    try {
      const res = await fetch("/api/signup/age-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: Number(birthMonth), year: Number(birthYear) }),
      });
      if (res.status === 500) {
        setLoading(false);
        setError(t("signup.failed"));
        return;
      }
      ageOk = res.ok;
    } catch {
      // Network trouble: no account without the check.
    }
    if (!ageOk) {
      setLoading(false);
      setError(t("signup.ageRefused"));
      return;
    }
    // Email block list (the Creator's list): there is no separate "is this email blocked?" question
    // to ask. The Before-User-Created hook (and, behind it, a database trigger) refuses a blocked
    // email with "email_blocked", and the error below shows the polite message. That way nobody can
    // use the hub to look up whether an address is on the list, apart from trying to sign up
    // (which Supabase protects with its captcha).
    const supabase = createClient();
    const { data, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      // Recorded by the database when the account is created: the age check passed
      // (only "old enough" is kept in the profile, never the birth month or year)
      // and ONE consent record (current Terms + Copyright Policy versions, the
      // screen language; policy item 1). The Privacy Policy is shown, not agreed to.
      // The link in the confirmation email signs the person in and opens the first-time questions
      // on whichever address this page is on (test or real).
      options: { captchaToken: ts.token, data: { name, birth_month: Number(birthMonth), birth_year: Number(birthYear), accepted_terms: true, ui_language: lang, digest_opt_in: digest, digest_country: digest && digestCountry ? digestCountry : null }, emailRedirectTo: `${window.location.origin}/auth/confirm?next=/onboarding` },
    });
    setLoading(false);
    ts.reset();
    if (signUpError) {
      // Never say whether an email already has an account (AOE-SEC-19): that case looks
      // exactly like a new sign-up ("check your email"). Password rules are still shown.
      if (signUpError.message.includes("age_refused")) {
        setError(t("signup.ageRefused"));
      } else if (isEmailBlockedMessage(signUpError.message)) {
        setError(t("signup.emailBlocked"));
      } else if (signUpError.message.includes("region_unknown")) {
        // Plain /blocked address: the cannot-tell flag is kept in sessionStorage,
        // not in the URL (no reason, country or address).
        storeBlockedUnknownReason();
        router.push("/blocked");
      } else if (signUpError.message.includes("region_blocked")) {
        router.push("/blocked");
      } else if (/already (been )?registered|already exists/i.test(signUpError.message)) {
        setNeedsEmailConfirmation(true);
      } else if (/password/i.test(signUpError.message)) {
        setError(t("signup.passwordWeak"));
      } else {
        setError(t("signup.failed"));
      }
      return;
    }
    if (data.session) {
      // Email confirmation is off for this project — go straight to
      // onboarding, matching the prototype's sign-up flow.
      router.push("/onboarding");
    } else {
      // Email confirmation is required before a session exists.
      setNeedsEmailConfirmation(true);
    }
  }

  if (needsEmailConfirmation) {
    return (
      <>
        <p role="heading" aria-level={1} className="title" style={{ marginBottom: 8 }}>{t("signup.checkEmail")}</p>
        <p className="muted">{rich(t("signup.confirmationSent", { email }), { b: (c) => <strong>{c}</strong> })}</p>
        <Button variant="primary" style={{ marginTop: 18 }} onClick={() => router.push("/login")}>
          {t("signup.goToLogin")}
        </Button>
      </>
    );
  }

  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 4 }}>{t("signup.title")}</p>
      <p className="muted" style={{ marginBottom: 14 }}>{t("signup.freeLine")}</p>
      <form onSubmit={handleSubmit}>
        <label className="field-label" style={{ marginTop: 0 }}>{t("signup.name")}</label>
        <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        <label className="field-label">{t("login.email")}</label>
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        <label className="field-label">{t("login.password")}</label>
        <PasswordInput
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
        />
        <p className="tiny" style={{ margin: "4px 0 0" }}>{t("signup.passwordHint")}</p>
        <label className="field-label" htmlFor="birth-month">{t("signup.birthLabel")}</label>
        <div className="row" style={{ gap: 8 }}>
          <select id="birth-month" required value={birthMonth} onChange={(e) => setBirthMonth(e.target.value)}>
            <option value="">{t("signup.birthMonth")}</option>
            {months.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
          </select>
          <select id="birth-year" required aria-label={t("signup.birthYear")} value={birthYear} onChange={(e) => setBirthYear(e.target.value)}>
            <option value="">{t("signup.birthYear")}</option>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <label className="row" style={{ gap: 8, marginTop: 14, alignItems: "flex-start", cursor: "pointer" }}>
          <input
            type="checkbox"
            required
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            style={{ width: "auto", marginTop: 3 }}
          />
          <span className="tiny">
            {rich(t("signup.agreeTerms"), {
              t: (c) => <Link href="/policy/terms" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
              y: (c) => <Link href="/policy/copyright" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
            })}
          </span>
        </label>
        <DigestOptIn checked={digest} onChecked={setDigest} country={digestCountry} onCountry={setDigestCountry} />
        <p className="tiny" style={{ margin: "8px 0 0" }}>
          {rich(t("signup.privacyNotice"), {
            p: (c) => <Link href="/policy/privacy" target="_blank" style={{ color: "var(--accent-link)" }}>{c}</Link>,
          })}
        </p>
        {error && (
          <p className="muted" style={{ color: "#b5471f", marginTop: 10 }}>
            {error}
          </p>
        )}
        {ts.widget}
        <Button variant="primary" type="submit" style={{ width: "100%", marginTop: 18 }} disabled={loading || !agreed || !birthMonth || !birthYear || !ts.ready}>
          {loading ? t("signup.submitting") : t("common.signUpFree")}
        </Button>
      </form>
      <p className="tiny" style={{ marginTop: 14 }}>
        {t("signup.haveAccount")}{" "}
        <Link href="/login" style={{ color: "var(--accent-link)" }}>
          {t("login.submit")}
        </Link>
      </p>
    </>
  );
}
