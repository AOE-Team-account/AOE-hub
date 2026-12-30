"use client";

import { useEffect, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { ACCOUNT_DELETED_KEY } from "@/contexts/AuthContext";

// Short goodbye note shown once on the page opened right after "Delete my account".
export function AccountDeletedNotice() {
  const { t } = useLanguage();
  const [show, setShow] = useState(false);

  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(ACCOUNT_DELETED_KEY) === "1") {
        window.sessionStorage.removeItem(ACCOUNT_DELETED_KEY);
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setShow(true);
      }
    } catch { /* no note without session storage */ }
  }, []);

  if (!show) return null;
  return (
    <div className="shell" role="status" aria-live="polite" style={{ marginTop: 12 }}>
      <div className="card row between" style={{ gap: 8 }}>
        <p className="muted" style={{ margin: 0 }}>{t("settings.accountDeleted")}</p>
        <button type="button" className="btn small" onClick={() => setShow(false)} aria-label={t("staff.close")}>
          ✕
        </button>
      </div>
    </div>
  );
}
