"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";

// Unpin from the pinned area of a board. Shown only to the person who pinned the item
// (the database checks it again). Since Dec 17, 2026 nobody else can unpin it, not even the Creator. Before Dec 17, 2026 only the Creator saw it, and when the Creator panel
// had locked (30 minutes without use) the database silently removed nothing and the button showed no error,
// so the pin looked impossible to remove. Now a locked panel is said plainly, with a link to unlock it.
export function CreatorUnpinButton({ board, itemId, pinnerId }: { board: "post" | "file"; itemId: string; pinnerId: string }) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"locked" | "error" | null>(null);
  if (!user || user.id !== pinnerId) return null;
  return (
    <span className="row wrap" style={{ gap: 6, alignItems: "center" }}>
      <Button
        size="small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setProblem(null);
          const { error } = await createClient().rpc("unpin_my_item", { p_board: board, p_item_id: itemId });
          setBusy(false);
          if (error) {
            setProblem(/Unlock the Creator panel/i.test(error.message) ? "locked" : "error");
            return;
          }
          router.refresh();
        }}
      >
        {t("pins.unpin")}
      </Button>
      {problem === "locked" && (
        <span className="tiny" role="alert">
          {t("pins.unpinLocked")} <Link href="/creator">{t("pins.openCreator")}</Link>
        </span>
      )}
      {problem === "error" && <span className="tiny" role="alert">{t("pins.unpinError")}</span>}
    </span>
  );
}
