"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { createClient } from "@/lib/supabase/client";
import { clearLanguageChoicePending, languageChoicePending, signInLanguageDecision } from "@/lib/i18n/language-choice";

// Keeps a signed-in member's language choice on their profile, so it follows
// them to any device. On sign-in a saved profile language wins over what this
// browser guessed; after that, every change the member makes is saved.
// If the member chose a language here that has not reached the profile yet
// (saves run one after another, and signing out can cut the last one short),
// that last choice is kept and saved instead.

// Saves run one after another, so a slower earlier save can never land after a later one.
let saveChain: Promise<unknown> = Promise.resolve();
let latestWanted: string | null = null;

function saveLanguage(userId: string, lang: string) {
  latestWanted = lang;
  saveChain = saveChain
    .then(() => createClient().from("profiles").update({ language: lang }).eq("id", userId))
    .then(({ error }) => {
      // Only the newest choice clears the note; a failed save keeps it for the next sign-in.
      if (!error && latestWanted === lang) clearLanguageChoicePending();
    })
    .catch(() => {});
}

export function LanguageSync() {
  const { user, hydrated } = useAuth();
  const { lang, setLang } = useLanguage();
  const adoptedFor = useRef<string | null>(null);
  const savedAs = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated || !user) return;
    // Once per sign-in: adopt the saved language, if there is one.
    if (adoptedFor.current !== user.id) {
      adoptedFor.current = user.id;
      savedAs.current = user.language;
      const decision = signInLanguageDecision({ pending: languageChoicePending(), profileLang: user.language, currentLang: lang });
      if (decision === "adopt" && user.language) {
        setLang(user.language, { fromProfile: true });
        return;
      }
      if (decision === "keep" || decision === "save") {
        savedAs.current = lang;
        saveLanguage(user.id, lang);
        return;
      }
      if (decision === "none" && languageChoicePending() && user.language === lang) clearLanguageChoicePending();
      return;
    }
    if (savedAs.current !== lang) {
      savedAs.current = lang;
      saveLanguage(user.id, lang);
    }
  }, [hydrated, user, lang, setLang]);

  return null;
}
