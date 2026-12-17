"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { accountHint } from "@/lib/auth/account-hint";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { CONTACT_EMAIL } from "@/lib/site";

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ForgotPassword />
    </Suspense>
  );
}

// Step 1 of resetting a password: ask for the email. The answer is the same
// whether or not the email has an account, so this page cannot be used to
// find out who is a member.
function ForgotPassword() {
  const { t } = useLanguage();
  const expired = useSearchParams().get("expired") === "1";
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let err: { message: string; status?: number } | null = null;
    try {
      ({ error: err } = await createClient().auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/auth/confirm?next=/reset-password`,
      }));
    } catch {
      err = { message: "network" };
    }
    setBusy(false);
    // Supabase answers the same whether or not the email has an account, so a real error means the
    // request itself failed (for example the service refused it or the network failed). Before
    // Dec 17, 2026 every error except a rate limit was shown as "sent", so people waited for an
    // email that was never sent. Now a failure says it was not sent. The message is neutral and
    // never says whether the email has an account.
    if (err) {
      if (err.status === 429 || /rate limit|too many|seconds/i.test(err.message)) return setError(t("forgot.slowDown"));
      // An answer that depends on whether the email has an account is treated as
      // "sent", so this page never tells whether an email is registered.
      if (!accountHint(err)) return setError(t("forgot.notSent"));
    }
    setSent(true);
  }

  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 4 }}>{t("forgot.title")}</p>
      {expired && !sent && <p className="muted" style={{ color: "#b5471f", marginBottom: 10 }}>{t("forgot.expired")}</p>}
      {sent ? (
        <div className="card">
          <p role="heading" aria-level={2} className="title" style={{ marginBottom: 4 }}>{t("forgot.checkEmail")}</p>
          <p className="muted">{t("forgot.sent")}</p>
          <p className="tiny" style={{ marginTop: 10 }}>
            <Link href="/login" style={{ color: "var(--accent-link)" }}>{t("forgot.backToLogin")}</Link>
          </p>
        </div>
      ) : (
        <form onSubmit={submit}>
          <p className="muted" style={{ marginBottom: 10 }}>{t("forgot.help")}</p>
          <label className="field-label" style={{ marginTop: 0 }}>{t("login.email")}</label>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          {error && <p className="muted" style={{ color: "#b5471f", marginTop: 8 }}>{error}</p>}
          <Button variant="primary" type="submit" style={{ width: "100%", marginTop: 14 }} disabled={busy || !email.trim()}>
            {busy ? t("forgot.sending") : t("forgot.send")}
          </Button>
          <p className="tiny" style={{ marginTop: 14 }}>
            <Link href="/login" style={{ color: "var(--accent-link)" }}>{t("forgot.backToLogin")}</Link>
          </p>
          {CONTACT_EMAIL && <p className="tiny" style={{ marginTop: 6 }}>{t("forgot.lostEmail", { email: CONTACT_EMAIL })}</p>}
        </form>
      )}
    </>
  );
}

