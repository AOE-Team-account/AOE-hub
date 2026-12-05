"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";
import { friendlyError } from "@/lib/i18n/friendly-error";

function Inner() {
  const { t } = useLanguage();
  const params = useSearchParams();
  const notice = params.get("notice");
  const token = params.get("token");

  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = message.trim();

  async function send() {
    if (sending || trimmed.length < 10) return;
    setSending(true);
    setError(null);

    try {
      const res = await fetch("/api/copyright-appeal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notice_id: notice, token, message }),
      });
      const d: { error?: string } = await res.json().catch(() => ({}));
      if (res.ok) {
        setSent(true);
      } else {
        setError(friendlyError(t, d.error, { status: res.status }));
      }
    } catch {
      setError(t("error.network"));
    } finally {
      setSending(false);
    }
  }

  if (!notice || !token) {
    return <p className="muted">{t("sa.badLink")}</p>;
  }

  if (sent) {
    return <p className="muted">{t("sa.sent")}</p>;
  }

  return (
    <div className="card">
      <p role="heading" aria-level={2} className="title">
        {t("sa.title")}
      </p>
      <p className="muted">{t("sa.intro")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          rows={6}
          maxLength={3000}
          placeholder={t("sa.placeholder")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          disabled={sending}
          style={{ width: "100%" }}
        />
        <div className="row" style={{ marginTop: 14 }}>
          <Button
            variant="primary"
            type="submit"
            disabled={sending || trimmed.length < 10}
          >
            {t("sa.send")}
          </Button>
        </div>
      </form>
      {error && (
        <p className="tiny" style={{ marginTop: 14 }}>
          {t("sa.failed", { error })}
        </p>
      )}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
