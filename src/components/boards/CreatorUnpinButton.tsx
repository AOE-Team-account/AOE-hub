"use client";

import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { Button } from "@/components/ui/Button";

// Shown only to the Creator: take any member's pin off the pinned area.
// (The database checks the Creator role again; this button is just the way in.)
export function CreatorUnpinButton({ board, itemId }: { board: "post" | "file"; itemId: string }) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const router = useRouter();
  if (!user?.isCreator) return null;
  return (
    <Button
      size="small"
      onClick={async () => {
        await createClient().rpc("unpin_my_item", { p_board: board, p_item_id: itemId });
        router.refresh();
      }}
    >
      {t("pins.unpin")}
    </Button>
  );
}
