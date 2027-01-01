"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth, useRequireAuthPage } from "@/contexts/AuthContext";
import { createClient } from "@/lib/supabase/client";
import { ChipRow, MultiChipRow } from "@/components/ui/ChipRow";
import { toggleReason, reasonForColumn, parseSavedOnboarding, type Reason, type Situation, type Referral } from "@/lib/onboarding-reasons";
import { safeReturnPath } from "@/lib/safe-return-path";
import { AiKeyForm, type AiKeyFormHandle } from "@/components/ai/AiKeyForm";
import { useLanguage } from "@/contexts/LanguageContext";
import type { UiKey } from "@/lib/i18n/strings";
import { DigestOptIn } from "@/components/ui/DigestOptIn";
import { DIGEST_OPT_IN_DEFAULT } from "@/lib/digest/config";

// Q1 widened from a homeschooling-experience scale to a broader "what's your
// situation" question, since the hub's stated audience is homeschool/
// unschool/school families alike, not just homeschoolers (2026-09 memory doc
// update). Which welcome card a newcomer sees on the Experience Board
// depends on this answer — see finish() below.
// "unspecified" (not stored) represents a genuinely skipped answer, the same
// way Q2 already uses "notsure" as its no-real-answer default.

const Q1_KEYS: { value: Situation; label: UiKey }[] = [
  { value: "homeschooling", label: "onboarding.q1.homeschooling" },
  { value: "in-school", label: "onboarding.q1.inSchool" },
  { value: "unschooling", label: "onboarding.q1.unschooling" },
  { value: "want-to-know-more", label: "onboarding.q1.wantToKnow" },
  { value: "new-way-of-learning", label: "onboarding.q1.newWay" },
  { value: "other", label: "onboarding.q1.other" },
];

const Q2_KEYS: { value: Reason; label: UiKey }[] = [
  { value: "curriculum", label: "onboarding.q2.curriculum" },
  { value: "community", label: "onboarding.q2.community" },
  { value: "philosophy", label: "onboarding.q2.philosophy" },
  { value: "other", label: "onboarding.q2.other" },
  { value: "notsure", label: "onboarding.q2.notSure" },
];

const Q3_KEYS: { value: Referral; label: UiKey }[] = [
  { value: "friend", label: "onboarding.q3.friend" },
  { value: "web-search", label: "onboarding.q3.webSearch" },
  { value: "social-media", label: "onboarding.q3.socialMedia" },
  { value: "youtube", label: "onboarding.q3.youtube" },
  { value: "other", label: "onboarding.q3.other" },
  { value: "unspecified", label: "onboarding.q3.unspecified" },
];

// Longest waits for the optional steps around saving, so Continue can't hang.
const KEY_CHECK_TIMEOUT_MS = 20000;
const REFRESH_TIMEOUT_MS = 4000;
const DIGEST_TIMEOUT_MS = 4000;

/** Resolves with the promise's value, or "timeout" if it takes longer than ms. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

export default function OnboardingPage() {
  const ready = useRequireAuthPage("/");
  const { user, consumePendingReturn, refreshProfile } = useAuth();
  const { t } = useLanguage();
  const Q1_OPTIONS = Q1_KEYS.map((o) => ({ value: o.value, label: t(o.label) }));
  const Q2_OPTIONS = Q2_KEYS.map((o) => ({ value: o.value, label: t(o.label) }));
  const Q3_OPTIONS = Q3_KEYS.map((o) => ({ value: o.value, label: t(o.label) }));
  const [situation, setSituation] = useState<Situation | null>(null);
  // All three questions are required (Carita, Dec 30, 2026, 4:34 PM). "Not sure yet" and
  // "Prefer not to say" count as answers. Only the AI key below stays optional.
  const [missing, setMissing] = useState<{ q1: boolean; q2: boolean; q3: boolean }>({ q1: false, q2: false, q3: false });
  // More than one answer is allowed; none picked is saved as "not sure".
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [referral, setReferral] = useState<Referral | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  // Stops a second Continue click while the first one is still saving.
  const finishing = useRef(false);
  const keyForm = useRef<AiKeyFormHandle>(null);
  // Unticked opt-in (owner decision, 11 Dec 2026, 3:23 PM): the weekly email box starts empty.
  const [digestOptIn, setDigestOptIn] = useState(DIGEST_OPT_IN_DEFAULT);
  const touched = useRef({ q1: false, q2: false, q3: false });

  // Pre-fill saved onboarding answers when a member reopens /onboarding.
  useEffect(() => {
    if (!ready || !user?.id) return;
    let cancelled = false;
    const supabase = createClient();
    (async () => {
      try {
        const rpcRes = await supabase.rpc("my_profile");
        const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
        if (cancelled || !row) return;
        const saved = parseSavedOnboarding(row as Record<string, unknown>);
        if (!touched.current.q1 && saved.situation) setSituation(saved.situation);
        if (!touched.current.q2 && saved.reasons.length > 0) setReasons(saved.reasons);
        if (!touched.current.q3 && saved.referral) setReferral(saved.referral);
      } catch {
        /* leave blank if profile cannot be read */
      }
    })();
    return () => { cancelled = true; };
  }, [ready, user?.id]);

  async function finish() {
    // Continue marks the first-time questions as done (onboarded_at), so sign-in stops sending the member
    // here. There is no Skip: all three questions must be answered first. (The "mainland China or not"
    // question was removed on Dec 17, 2026: every member sees every AI service.)
    const now = { q1: !situation, q2: reasons.length === 0, q3: !referral };
    setMissing(now);
    if (now.q1 || now.q2 || now.q3) return;
    if (finishing.current) return;
    finishing.current = true;
    setSaveError(false);
    setSaving(true);
    const stop = () => {
      finishing.current = false;
      setSaving(false);
    };

    if (user && situation) {
      // A typed-in AI key is verified first; if it's wrong, stay here so it
      // can be fixed (the form shows why) rather than silently dropping it.
      // A key check that never answers must not leave Continue stuck.
      let keyOk = false;
      try {
        keyOk = (await withTimeout(Promise.resolve(keyForm.current?.submitIfFilled() ?? true), KEY_CHECK_TIMEOUT_MS)) === true;
      } catch {
        keyOk = false;
      }
      if (!keyOk) {
        stop();
        return;
      }
      const supabase = createClient();
      let saveFailed = false;
      try {
        const { error } = await supabase
          .from("profiles")
          .update({
            onboarding_experience: situation,
            onboarding_reason: reasonForColumn(reasons),
            referral_source: !referral || referral === "unspecified" ? null : referral,
            onboarded_at: new Date().toISOString(),
          })
          .eq("id", user.id);
        saveFailed = !!error;
      } catch {
        saveFailed = true;
      }
      if (saveFailed) {
        // Don't move on as if it saved: the member would only be sent back here.
        setSaveError(true);
        stop();
        return;
      }
      // Refreshing the profile in memory is nice to have; it must not hold up leaving.
      await withTimeout(refreshProfile().catch(() => undefined), REFRESH_TIMEOUT_MS);
    }

    // The weekly email is saved only when the member ticked the box here. An unticked box never switches
    // anything off; left untouched, nothing is written, so a new account stays off (the database default).
    if (digestOptIn) {
      await withTimeout(
        fetch("/api/digest/preferences", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ opt_in: true }),
        }).catch(() => null),
        DIGEST_TIMEOUT_MS
      );
    }

    // Sent here by sign-in with ?next=… : carry on to that page (only a safe same-site path is used).
    const nextParam = new URLSearchParams(window.location.search).get("next");
    const pending = consumePendingReturn();
    const target = nextParam ? safeReturnPath(nextParam, pending) : pending;
    // Every new member gets a welcome card on the Experience Board, tuned to
    // their Q1 answer — someone already homeschooling/unschooling is new to
    // the HUB, not to the idea, so their card is about sharing experience
    // and finding others like them, not "here's what this is." See
    // ExperienceBoardClient.tsx for the four variants.
    if (situation && target === "/experience") {
      window.localStorage.setItem("aoehub.welcomeSituation", situation);
    }
    // A full page load, not router.push: a client-side navigation can reuse the
    // redirect-to-onboarding answer the router cached when this member opened the
    // board before finishing the questions, which left them sitting on this page.
    // The button stays on "Saving…" until the next page takes over.
    window.location.assign(target);
  }

  if (!ready) return <p className="muted">{t("common.loading")}</p>;


  return (
    <>
      <p role="heading" aria-level={1} className="title" style={{ marginBottom: 4 }}>{t("onboarding.welcome")}</p>
      <p className="muted" style={{ marginBottom: 20 }}>{t("onboarding.intro")}</p>

      <p className="field-label" style={{ marginTop: 0 }}>{t("onboarding.q1")}</p>
      <ChipRow radio ariaLabel={t("onboarding.q1")} options={Q1_OPTIONS} value={situation} onChange={(v) => { touched.current.q1 = true; setSituation(v); setMissing((m) => ({ ...m, q1: false })); }} />
      {missing.q1 && <p className="muted" role="alert" style={{ color: "#b5471f", marginTop: 6 }}>{t("onboarding.q1Required")}</p>}

      <p className="field-label">{t("onboarding.q2")}</p>
      <p className="tiny" style={{ margin: "-6px 0 8px" }}>{t("onboarding.q2.hint")}</p>
      <MultiChipRow options={Q2_OPTIONS} values={reasons} onToggle={(v) => { touched.current.q2 = true; setReasons((cur) => toggleReason(cur, v)); setMissing((m) => ({ ...m, q2: false })); }} />
      {missing.q2 && <p className="muted" role="alert" style={{ color: "#b5471f", marginTop: 6 }}>{t("onboarding.q2Required")}</p>}

      <p className="field-label">{t("onboarding.q3")}</p>
      <ChipRow radio ariaLabel={t("onboarding.q3")} options={Q3_OPTIONS} value={referral} onChange={(v) => { touched.current.q3 = true; setReferral(v); setMissing((m) => ({ ...m, q3: false })); }} />
      {missing.q3 && <p className="muted" role="alert" style={{ color: "#b5471f", marginTop: 6 }}>{t("onboarding.q3Required")}</p>}

      <DigestOptIn checked={digestOptIn} onChecked={setDigestOptIn} labelKey="digest.optInLabel" />

      <p className="field-label">{t("onboarding.aiTitle")}</p>
      <p className="tiny" style={{ marginBottom: 8 }}>{t("settings.aiBody")}</p>
      <AiKeyForm ref={keyForm} standalone={false} hideRecommend />

      {saveError && <p className="muted" role="alert" style={{ color: "#b5471f", marginTop: 16 }}>{t("onboarding.saveError")}</p>}

      <button
        className="btn primary"
        style={{ width: "100%", marginTop: 20 }}
        disabled={saving}
        onClick={() => finish()}
      >
        {saving ? t("common.saving") : t("common.continue")}
      </button>
    </>
  );
}
