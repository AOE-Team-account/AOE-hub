import type { Metadata } from "next";
import { getServerT } from "@/lib/i18n/server";
import { signingKey } from "@/lib/server-secrets";
import { checkDigestToken } from "@/lib/digest/token";
import { DigestConfirm } from "./DigestConfirm";

export const metadata: Metadata = { title: "AOEhub", robots: { index: false, follow: false } };

// Where the links in the weekly email land (?t=signed token). It only SHOWS a confirm button; the
// switch-off itself is a POST to /api/digest/unsubscribe (a plain visit, or a mail scanner opening
// the link, changes nothing). "u" = the member's own unsubscribe, "p" = a parent or guardian.
export default async function DigestPage({ searchParams }: { searchParams: Promise<{ t?: string | string[] }> }) {
  const { t } = await getServerT();
  const raw = (await searchParams).t;
  const token = Array.isArray(raw) ? raw[0] : raw;
  const checked = checkDigestToken(signingKey("aoehub-weekly-digest"), token);
  if (!checked || !token) {
    return (
      <div className="card">
        <p role="heading" aria-level={1} className="title" style={{ marginTop: 0 }}>{t("digest.page.invalidTitle")}</p>
        <p className="muted">{t("digest.page.invalid")}</p>
      </div>
    );
  }
  const parent = checked.purpose === "p";
  if (checked.purpose === "a") {
    return (
      <DigestConfirm
        token={token}
        title={t("answererDigest.page.title")}
        body={t("answererDigest.page.body")}
        button={t("answererDigest.page.button")}
        done={t("answererDigest.page.done")}
        error={t("digest.page.error")}
        working={t("common.saving")}
      />
    );
  }
  return (
    <DigestConfirm
      token={token}
      title={t(parent ? "digest.parent.title" : "digest.unsub.title")}
      body={t(parent ? "digest.parent.body" : "digest.unsub.body")}
      button={t(parent ? "digest.parent.button" : "digest.unsub.button")}
      done={t(parent ? "digest.parent.done" : "digest.unsub.done")}
      error={t("digest.page.error")}
      working={t("common.saving")}
    />
  );
}
