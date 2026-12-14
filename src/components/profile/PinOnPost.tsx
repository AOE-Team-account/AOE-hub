"use client";

import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";

/** True for members who may pin: the Answerer and Verified badges (the Creator gives them). */
export function useCanPin(): boolean {
  const { user } = useAuth();
  return Boolean(user?.badges.some((b) => b === "answerer" || b === "verified"));
}

/** Pins a just-published item. Returns false if the database refused (for example the pin limit). */
export async function pinAfterPost(board: "post" | "file", itemId: string): Promise<boolean> {
  const { error } = await createClient().rpc("pin_my_item", { p_board: board, p_item_id: itemId });
  return !error;
}

// The tick-box on the "new post" and "new file" pages. Unticked by default; only members who may pin see it.
export function PinOnPostOption({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useLanguage();
  if (!useCanPin()) return null;
  return (
    <label className="check-item" style={{ alignItems: "flex-start", marginTop: 14 }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: "auto", marginTop: 3 }} />
      <span>
        {t("pins.alsoPin")}
        <br />
        <span className="tiny">{t("pins.alsoPinHelp")}</span>
      </span>
    </label>
  );
}
