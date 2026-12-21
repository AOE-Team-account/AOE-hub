"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "./AuthContext";
import type { ReportTargetType } from "@/lib/types";

interface ReportTarget {
  targetType: ReportTargetType;
  targetId: string;
}

interface ReportContextValue {
  target: ReportTarget | null;
  openReport: (target: ReportTarget) => void;
  closeReport: () => void;
  /** Bumped each time a report is sent, so the confirmation banner (outside the modal) shows. */
  sentNotice: number;
  noteReportSent: () => void;
}

const ReportContext = createContext<ReportContextValue | null>(null);

export function ReportProvider({ children }: { children: ReactNode }) {
  const { requireAuth } = useAuth();
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [sentNotice, setSentNotice] = useState(0);

  const value = useMemo(
    () => ({
      target,
      openReport: (t: ReportTarget) => {
        if (requireAuth()) setTarget(t);
      },
      closeReport: () => setTarget(null),
      sentNotice,
      noteReportSent: () => setSentNotice((n) => n + 1),
    }),
    // requireAuth must be the CURRENT one: with only [target] here, the menu kept the
    // first version (made before the session had loaded), so a signed-in member was
    // still asked to sign in when they tapped "⋯".
    [target, sentNotice, requireAuth]
  );

  return <ReportContext.Provider value={value}>{children}</ReportContext.Provider>;
}

export function useReport() {
  const ctx = useContext(ReportContext);
  if (!ctx) throw new Error("useReport must be used within ReportProvider");
  return ctx;
}
