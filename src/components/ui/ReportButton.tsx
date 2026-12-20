"use client";

import { useAuth } from "@/contexts/AuthContext";
import { useReport } from "@/contexts/ReportContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { sameId } from "@/components/ui/ItemMenu";
import { useSessionUserId } from "@/lib/auth/use-session-user-id";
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
  const sessionId = useSessionUserId();
  const mine = Boolean(authorId) && (sameId(user?.id, authorId) || sameId(sessionId, authorId));

  if (mine) return null;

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
