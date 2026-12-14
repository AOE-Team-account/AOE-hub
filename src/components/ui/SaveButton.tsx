"use client";

import { useCallback, useState } from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";
import { Button } from "@/components/ui/Button";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

/** One shared "saving → saved" pattern for every Save button in Settings.
 *  Call begin() when the save starts, succeed() or fail() when it ends, and reset()
 *  whenever the person changes a value again (that wakes the button up). */
export function useSaveState() {
  const [status, setStatus] = useState<SaveStatus>("idle");
  const begin = useCallback(() => setStatus("saving"), []);
  const succeed = useCallback(() => setStatus("saved"), []);
  const fail = useCallback(() => setStatus("error"), []);
  const reset = useCallback(() => setStatus((s) => (s === "saving" ? s : "idle")), []);
  return { status, begin, succeed, fail, reset };
}

/** Idle: normal label. Saving: "Saving…", disabled. Saved: "Saved ✓", faded and disabled until
 *  reset() is called. Error: normal label and active, so the person can try again. */
export function SaveButton({
  status,
  onClick,
  disabled = false,
  idleKey = "common.save",
  savingKey = "common.saving",
  size = "default",
}: {
  status: SaveStatus;
  onClick: () => void;
  disabled?: boolean;
  idleKey?: UiKey;
  savingKey?: UiKey;
  size?: "default" | "small";
}) {
  const { t } = useLanguage();
  const saved = status === "saved";
  const saving = status === "saving";
  return (
    <Button
      variant="primary"
      size={size}
      type="button"
      onClick={onClick}
      disabled={disabled || saving || saved}
      aria-live="polite"
      style={saved ? { opacity: 0.6 } : undefined}
    >
      {saving ? t(savingKey) : saved ? t("common.savedCheck") : t(idleKey)}
    </Button>
  );
}
