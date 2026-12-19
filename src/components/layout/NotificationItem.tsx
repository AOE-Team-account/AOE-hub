"use client";

import { useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useLanguage } from "@/contexts/LanguageContext";
import { notificationText } from "@/lib/notifications/text";
import { Translated } from "@/components/ui/Translated";

interface N { id: string; body: string; kind?: string | null; data?: unknown }

// One notification in the bell. Known kinds are shown from the site's own translations. A copyright removal
// keeps the copyright (DMCA) flow: it says it was for copyright, offers a copy of the notice (loaded only for
// the affected member, migration 48), and links to the counter-notice and appeal page.
export function NotificationRow({ n, onNavigate }: { n: N; onNavigate?: () => void }) {
  const { t } = useLanguage();
  const [copy, setCopy] = useState<null | { claimant_name: string; rights_holder: string | null; original_work: string; infringing_url: string }>(null);
  const [state, setState] = useState<"idle" | "loading" | "missing">("idle");
  const known = notificationText(t, n);
  const dataObj = n.data && typeof n.data === "object" ? (n.data as Record<string, unknown>) : null;
  const noticeId = n.kind === "copyright-removed" ? dataObj?.notice_id ?? null : null;
  const rawHref = typeof dataObj?.href === "string" ? dataObj.href : "";
  const safeHref = rawHref.startsWith("/") && !rawHref.startsWith("//") ? rawHref : null;
  const reportStatus = n.kind === "report-filed"
    ? (dataObj?.report_status === "done" ? "done" : "open")
    : null;

  async function loadCopy() {
    if (typeof noticeId !== "string") return setState("missing");
    setState("loading");
    const { data, error } = await createClient().rpc("my_copyright_notice_copy", { p_notice: noticeId });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) return setState("missing");
    setCopy(row);
    setState("idle");
  }

  return (
    <div className="notif-item">
      {reportStatus && (
        <span
          className={"notif-report-status notif-report-status-" + reportStatus}
          style={{
            display: "inline-block",
            fontSize: 11,
            fontWeight: 600,
            padding: "1px 6px",
            borderRadius: 999,
            marginInlineEnd: 6,
            background: reportStatus === "open" ? "#fde8e8" : "#e6f4ea",
            color: reportStatus === "open" ? "#b71c1c" : "#1e6b34",
            border: reportStatus === "open" ? "1px solid #f5bcbc" : "1px solid #b7dfc2",
          }}
        >
          {t(reportStatus === "open" ? "notif.reportStatus.open" : "notif.reportStatus.done")}
        </span>
      )}
      {safeHref ? (
        <Link href={safeHref} onClick={onNavigate} style={{ color: "inherit", textDecoration: "none", display: "block" }}>
          {known ?? <Translated type="notification" id={n.id} field="body" text={n.body} as="span" marker />}
        </Link>
      ) : (
        known ?? <Translated type="notification" id={n.id} field="body" text={n.body} as="span" marker />
      )}
      {n.kind === "copyright-removed" && (
        <div className="tiny" style={{ marginTop: 4 }}>
          {!copy && (
            <button type="button" onClick={loadCopy} disabled={state === "loading"} style={{ background: "none", border: 0, padding: 0, color: "var(--accent-link)", cursor: "pointer", font: "inherit" }}>
              {t("notice.copyrightShowCopy")}
            </button>
          )}
          {state === "missing" && <span> {t("notice.copyrightCopyMissing")}</span>}
          {copy && (
            <div style={{ marginTop: 4 }}>
              <p style={{ margin: 0 }}><strong>{t("notice.copyrightCopyTitle")}</strong></p>
              <p style={{ margin: 0 }}>{t("notice.copyrightClaimant", { name: copy.rights_holder || copy.claimant_name })}</p>
              <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{t("notice.copyrightWork", { work: copy.original_work })}</p>
              <p style={{ margin: 0, overflowWrap: "anywhere" }}>{t("notice.copyrightUrl", { url: copy.infringing_url })}</p>
            </div>
          )}
          <p style={{ margin: "4px 0 0" }}><Link href="/appeal">{t("notice.copyrightCounterRoute")}</Link></p>
        </div>
      )}
    </div>
  );
}
