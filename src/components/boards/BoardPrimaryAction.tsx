"use client";

import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { useIsBuzzStaff } from "@/components/buzzora/StaffTools";

/**
 * Large action button beside a board title (design's "New post" button).
 * Experience and File boards: goes to the same /experience/new and /files/new
 * pages as the header "+" menu. A guest who opens those pages gets the sign-in
 * prompt and is sent back to the board, so the button is never a dead end.
 * Buzzora: only the Creator and Watchers may post there, so only they see it.
 * It opens the board's own posting form (the same form as ?new=1).
 */
export function BoardPrimaryAction({ board }: { board: "experience" | "files" | "buzzora" }) {
  const { t } = useLanguage();
  const { hydrated } = useAuth();
  const staff = useIsBuzzStaff();

  if (board === "buzzora") {
    if (!hydrated || !staff) return null;
    return (
      <button
        type="button"
        className="btn primary board-primary-action"
        onClick={() => {
          const opener = document.querySelector<HTMLButtonElement>("[data-buzz-open]");
          if (opener) {
            opener.click();
            requestAnimationFrame(() => {
              document.querySelector<HTMLElement>("[data-buzz-form] input, [data-buzz-form] select")?.focus();
            });
          } else {
            document.querySelector<HTMLElement>("[data-buzz-form]")?.scrollIntoView({ block: "start" });
          }
        }}
      >
        {t("board.postBuzzora")}
      </button>
    );
  }

  return (
    <Link href={board === "files" ? "/files/new" : "/experience/new"} className="btn primary board-primary-action">
      {board === "files" ? t("nav.uploadFile") : t("board.createPost")}
    </Link>
  );
}
