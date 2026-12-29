"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/contexts/LanguageContext";

/** While a file is still being scanned, quietly reload the page every few seconds (for up to ten minutes).
 *  When the scan finishes while the member is watching, say so in a friendly way instead of just going quiet. */
export function ScanWatcher({ active, problem = false }: { active: boolean; problem?: boolean }) {
  const router = useRouter();
  const { t } = useLanguage();
  const wasActive = useRef(false);
  const [justFinished, setJustFinished] = useState(false);
  useEffect(() => {
    if (!active) return;
    let rounds = 0;
    const timer = setInterval(() => {
      rounds++;
      router.refresh();
      if (rounds >= 60) clearInterval(timer);
    }, 10_000);
    return () => clearInterval(timer);
  }, [active, router]);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setJustFinished(false);
    } else if (wasActive.current) {
      wasActive.current = false;
      setJustFinished(true);
    }
  }, [active]);
  if (!justFinished || active) return null;
  return (
    <p className="policy-note" role="status" style={{ marginBottom: 10 }}>
      {t(problem ? "file.scanDoneProblem" : "file.scanPassed")}
    </p>
  );
}
