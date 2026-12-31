"use client";

import { useAuth } from "@/contexts/AuthContext";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { sameId } from "@/components/ui/ItemMenu";
import { useSessionUser } from "@/lib/auth/use-session-user-id";
import type { ReportTargetType } from "@/lib/types";

// Red Report button shown at the bottom of a post or file detail page, right above
// the comments area. Hidden when the signed-in viewer is the author of the item.
export function ReportButton({
  targetType,
  targetId,
  authorId,
  inline = false,
}: {
  targetType: ReportTargetType;
  targetId: string;
  authorId?: string;
  inline?: boolean;
}) {
  const { user } = useAuth();
  const { openReport } = useReport();
  const { t } = useLanguage();
  const session = useSessionUser();
  const { hydrated } = useAuth();
  const mine = Boolean(authorId) && (sameId(user?.id, authorId) || sameId(session.id, authorId));

  if (mine) return null;
  // Until we know who is signed in, don't show Report: on your own post it would
  // flash first and then disappear. A same-size placeholder keeps the layout steady.
  if (authorId && (!session.checked || !hydrated)) {
    return <span className="btn danger small report-btn" aria-hidden="true" style={{ visibility: "hidden" }}>{t("report.button")}</span>;
  }

  const btn = (
    <button
      type="button"
      className="btn danger small report-btn"
      onClick={(e) => {
        e.stopPropagation();
        openReport({ targetType, targetId });
      }}
    >
      {t("report.button")}
    </button>
  );
  if (inline) return btn;
  return <div className="detail-report-bar">{btn}</div>;
}
