"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { accountHint } from "@/lib/auth/account-hint";
import { useAuth, AFTER_SIGN_IN_KEY } from "@/contexts/AuthContext";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { useLanguage } from "@/contexts/LanguageContext";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { contactSentence } from "@/lib/site";
import { Button } from "@/components/ui/Button";
import { safeReturnPath } from "@/lib/safe-return-path";

const loginHelpLinkStyle = {
  color: "var(--accent-link)",
  display: "inline-flex",
  alignItems: "center",
  minHeight: 24,
} as const;

function LoginForm() {
  const searchParams = useSearchParams();
  const { consumePendingReturn } = useAuth();
  const { t } = useLanguage();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // "Resend confirmation email": shown after a "not confirmed" sign-in error. A short cooldown stops repeat clicks.
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [resendNote, setResendNote] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  // True once the member clicks a link on this page while signing in (e.g. Profile
  // in the header, which already shows them signed in). Their choice wins.
  const leftByLink = useRef(false);
  const signingIn = useRef(false);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!signingIn.current) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a[href]");
      const href = a?.getAttribute("href") ?? "";
      if (href.startsWith("/") && !href.startsWith("/login")) leftByLink.current = true;
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  async function resendConfirmation() {
    if (!email.trim()) {
      setResendNote(t("login.resendNeedEmail"));
      return;
    }
    setResendBusy(true);
    setResendNote(null);
    // The answer is always the same, so nobody can use this to find out which emails have accounts.
    let failed: { message: string; status?: number } | null = null;
    try {
      ({ error: failed } = await createClient()
        .auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo: `${window.location.origin}/auth/confirm?next=/onboarding` } }));
    } catch {
      failed = { message: "network" };
    }
    setResendBusy(false);
    // Before Dec 17, 2026 a failed resend still said "sent". Now a failure says it was not sent
    // (a rate limit says to wait). The message never says whether the email has an account.
    if (failed) {
      const limited = failed.status === 429 || /rate limit|too many|seconds/i.test(failed.message);
      // Errors that depend on whether the email has an account (or is already
      // confirmed) get the same note as a success, so nobody can look that up.
      if (limited || !accountHint(failed)) {
        setResendNote(limited ? t("forgot.slowDown") : t("login.resendFailed"));
        return;
      }
    }
    setResendNote(t("login.resendDone"));
    setCooldown(60);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNeedsConfirm(false);
    setResendNote(null);
    setLoading(true);
    signingIn.current = true;
    leftByLink.current = false;
    const supabase = createClient();
    let signInError: { message: string; status?: number } | null;
    try {
      ({ error: signInError } = await supabase.auth.signInWithPassword({ email, password }));
    } catch {
      // Network trouble: say so instead of leaving the button stuck on "Logging in".
      setLoading(false);
      setError(t("error.network"));
      return;
    }
    setLoading(false);
    if (signInError) {
      if (/not confirmed/i.test(signInError.message)) setNeedsConfirm(true);
      // A suspended or deleted account is blocked at sign-in by the auth service.
      setError(
        /banned/i.test(signInError.message)
          ? `${t("login.banned")} ${contactSentence(t)}`
          : /invalid login credentials/i.test(signInError.message)
            ? t("login.badCredentials")
            : /not confirmed/i.test(signInError.message)
              ? t("login.notConfirmed")
              : friendlyError(t, signInError.message, { status: signInError.status })
      );
      return;
    }
    const nextParam = searchParams.get("next");
    const target = nextParam !== null && nextParam !== ""
      ? safeReturnPath(nextParam)
      : safeReturnPath(consumePendingReturn());
    // Leave the login form as soon as the session exists. The first-time questions
    // check (a member who has not finished them, no onboarded_at yet, is sent to
    // /onboarding once) happens on the next page, after the profile loads there,
    // so it no longer keeps the member waiting on "Logging in…".
    // Leave the note even if the member already opened another page: the
    // first-time check then runs on whichever page they end up on.
    try { window.sessionStorage.setItem(AFTER_SIGN_IN_KEY, target); } catch { /* onboarding check is skipped */ }
    if (leftByLink.current || window.location.pathname !== "/login") {
      // The member already chose another page; don't pull them away from it.
      signingIn.current = false;
      return;
    }
    // A full page load, so the next page is drawn with the new session. A client
    // navigation could keep showing the filled-in login form.
    window.location.assign(target);
  }

  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 14 }}>{t("login.title")}</p>
      {searchParams.get("expired") === "1" && (
        <p className="muted" role="status" style={{ color: "#b5471f", marginBottom: 10 }}>{t("login.confirmExpired")}</p>
      )}
      <form onSubmit={handleSubmit}>
        <label className="field-label" style={{ marginTop: 0 }}>{t("login.email")}</label>
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        <label className="field-label">{t("login.password")}</label>
        <PasswordInput
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
        {error && (
          <p className="muted" style={{ color: "#b5471f", marginTop: 10 }}>
            {error}
          </p>
        )}
        {needsConfirm && (
          <div style={{ marginTop: 8 }}>
            <Button type="button" size="small" onClick={resendConfirmation} disabled={resendBusy || cooldown > 0}>
              {resendBusy ? t("login.resendSending") : cooldown > 0 ? t("login.resendWait", { n: cooldown }) : t("login.resend")}
            </Button>
            {resendNote && <p className="tiny" role="status" style={{ marginTop: 8 }}>{resendNote}</p>}
          </div>
        )}
        <Button variant="primary" type="submit" style={{ width: "100%", marginTop: 18 }} disabled={loading}>
          {loading ? t("login.submitting") : t("login.submit")}
        </Button>
      </form>
      <p className="tiny" style={{ marginTop: 14 }}>
        <Link href="/forgot-password" style={loginHelpLinkStyle}>{t("login.forgot")}</Link>
      </p>
      <p className="tiny" style={{ marginTop: 6 }}>
        {t("login.newHere")}{" "}
        <Link href="/signup" style={loginHelpLinkStyle}>
          {t("common.signUpFree")}
        </Link>
      </p>
    </>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
