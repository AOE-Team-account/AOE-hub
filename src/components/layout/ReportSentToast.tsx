"use client";

import { useEffect, useState } from "react";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";

const VISIBLE_MS = 5000;

// "Report sent — thank you!" banner. It lives in the app shell, OUTSIDE the report
// modal, so it stays on screen after the modal closes (Dec 21, 2026).
export function ReportSentToast() {
  const { sentNotice } = useReport();
  const { t } = useLanguage();
  // The notice number that was closed (by the timer or the ✕ button).
  const [closed, setClosed] = useState(0);
  const visible = sentNotice > 0 && closed !== sentNotice;

  useEffect(() => {
    if (!sentNotice) return;
    const timer = setTimeout(() => setClosed(sentNotice), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [sentNotice]);

  // The live region is always in the page (empty when idle) so screen readers announce the message.
  return (
    <div className="report-sent-live" role="status" aria-live="polite">
      {visible && (
        <div className="report-sent-toast">
          <span>{t("report.sent")}</span>
          <button type="button" className="btn small" onClick={() => setClosed(sentNotice)} aria-label={t("staff.close")}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
