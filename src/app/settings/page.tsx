"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTheme, type FontCode } from "@/contexts/ThemeContext";
import { FONT_CODES } from "@/lib/profile-look";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { useLanguage } from "@/contexts/LanguageContext";
import { THEME_SWATCH_ORDER, TEXT_ZOOM_OPTIONS, type TextZoom } from "@/lib/theme-presets";
import { rich } from "@/lib/i18n/rich";
import { Segmented } from "@/components/ui/Segmented";
import { Toggle } from "@/components/ui/Toggle";
import { useAuth } from "@/contexts/AuthContext";
import type { UiKey } from "@/lib/i18n/strings";
import { AiKeyForm } from "@/components/ai/AiKeyForm";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { DigestSettingsCard } from "@/components/ui/DigestSettingsCard";
import { friendlyError } from "@/lib/i18n/friendly-error";
import { SeasonWeatherControls } from "@/components/layout/SeasonWeatherControls";

const ZOOM_FONT_SIZE: Record<TextZoom, number> = { 0.9: 12, 1: 15, 1.15: 18, 1.3: 21 };

export default function SettingsPage() {
  const { themeKey, setThemeKey, dark, setDark, textZoom, setTextZoom, fontChoice, setFontChoice } = useTheme();
  const { t, machineTranslated } = useLanguage();
  const [notifyOn, setNotifyOn] = useState(true);
  const { status, user, signOutAfterAccountDeleted } = useAuth();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // The sign-in email comes from the session already in this browser (no extra profile read).
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  useEffect(() => {
    if (status !== "authed") return;
    let live = true;
    createClient().auth.getSession().then(({ data }) => {
      if (live) setAccountEmail(data.session?.user?.email ?? null);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [status]);
  const accountName = user?.displayName || user?.name || "";
  const signedInLine = status === "authed" && (accountName || accountEmail) ? (
    <p className="muted" data-testid="signed-in-as" style={{ marginBottom: 12 }}>
      {accountEmail && accountName
        ? t("settings.signedInAs", { name: accountName, email: accountEmail })
        : t("settings.signedInAsName", { name: accountName || accountEmail || "" })}
    </p>
  ) : null;

  async function deleteMyAccount() {
    setDeleting(true);
    setDeleteError(null);
    const { error } = await createClient().rpc("delete_my_account");
    setDeleting(false);
    if (error) {
      setDeleteError(friendlyError(t, error.message, { extra: [[/Creator account/i, "settings.deleteCreator"]] }));
      return;
    }
    signOutAfterAccountDeleted(); // forgets this browser's session and opens the boards with a short goodbye note
  }

  return (
    <>
      {signedInLine}
      <section className="settings-block">
        <p className="label">{t("settings.appearance")}</p>
        <Segmented
          options={[
            { value: "light", label: t("settings.light") },
            { value: "dark", label: t("settings.dark") },
          ]}
          value={dark ? "dark" : "light"}
          onChange={(v) => setDark(v === "dark")}
        />
        <p className="tiny" style={{ margin: "14px 0 8px", fontWeight: 500 }}>{t("settings.theme")}</p>
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
          {THEME_SWATCH_ORDER.map((sw) => (
            <button
              key={sw.key}
              className={`swatch${themeKey === sw.key ? " active" : ""}`}
              style={{ background: sw.color }}
              title={t(`theme.${sw.key}` as UiKey)}
              onClick={() => setThemeKey(sw.key)}
            />
          ))}
        </div>
        <p className="tiny">{t("settings.themeHint")}</p>
        <p className="tiny" style={{ margin: "14px 0 8px", fontWeight: 500 }}>{t("settings.font")}</p>
        <Segmented
          options={FONT_CODES.map((code) => ({ value: code, label: t(`profile.font.${code}` as UiKey) }))}
          value={fontChoice}
          onChange={(v) => {
            const next = v as FontCode;
            setFontChoice(next);
            if (user) void createClient().from("profiles").update({ post_font: next }).eq("id", user.id);
          }}
        />
        <p className="tiny" style={{ marginTop: 6 }}>{t("settings.fontHint")}</p>
      </section>

      <section className="settings-block settings-climate">
        <p className="label">{t("climate.title")}</p>
        <SeasonWeatherControls idPrefix="settings" showTitle={false} />
      </section>

      <section className="settings-block">
        <p className="label">{t("settings.textSize")}</p>
        <div className="seg">
          {TEXT_ZOOM_OPTIONS.map((z) => (
            <button
              key={z}
              className={textZoom === z ? "active" : ""}
              style={{ fontSize: ZOOM_FONT_SIZE[z] }}
              onClick={() => setTextZoom(z)}
            >
              A
            </button>
          ))}
        </div>
        <p className="tiny" style={{ marginTop: 6 }}>{t("settings.textSizeHint")}</p>
      </section>

      <section className="settings-block">
        <p className="label">{t("common.language")}</p>
        <LanguageSelect style={{ width: "auto", maxWidth: 260 }} />
        <p className="tiny" style={{ marginTop: 6 }}>{t("settings.languageHint")}</p>
        {machineTranslated && <p className="tiny" style={{ marginTop: 4 }}>{t("common.machineTranslated")}</p>}
      </section>

      {status === "authed" && (
        <section className="settings-block">
          <p className="label">{t("settings.twoStepTitle")}</p>
          <p className="tiny" style={{ marginBottom: 10 }}>{t("settings.twoStepBody")}</p>
          <Link href="/security" className="btn primary small">{t("settings.twoStepManage")}</Link>
        </section>
      )}

      {status === "authed" && (
        <section className="settings-block">
          <p className="label">{t("settings.aiTitle")}</p>
          <p className="tiny" style={{ marginBottom: 10 }}>{t("settings.aiBody")}</p>
          <AiKeyForm />
        </section>
      )}

      {status === "authed" && <DigestSettingsCard />}

      <section className="settings-block">
        <p className="label">{t("settings.notifications")}</p>
        <div className="card row between">
          <p className="muted" style={{ margin: 0 }}>{t("settings.notifyReplies")}</p>
          <Toggle on={notifyOn} onChange={setNotifyOn} label={t("settings.notifyReplies")} />
        </div>
      </section>

      {status === "authed" && (
        <section className="settings-block">
          <p className="label">{t("settings.dataTitle")}</p>
          <p className="tiny" style={{ marginBottom: 10 }}>{t("settings.dataBody")}</p>
          <a className="btn primary small" href="/api/my-data" download>{t("settings.dataButton")}</a>
        </section>
      )}

      {status === "authed" && (
        <section className="settings-block">
          <p className="label">{t("settings.deleteTitle")}</p>
          <p className="tiny" style={{ marginBottom: 10 }}>{t("settings.deleteBody")}</p>
          <Button variant="danger" onClick={() => setDeleteOpen(true)}>{t("settings.deleteTitle")}</Button>
        </section>
      )}

      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)}>
        <p role="heading" aria-level={2} className="title">{t("settings.deleteConfirmTitle")}</p>
        {signedInLine}
        <p className="muted" style={{ marginBottom: 12 }}>{rich(t("settings.deleteConfirmBody"), { b: (c) => <strong>{c}</strong> })}</p>
        <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" autoComplete="off" />
        {deleteError && <p className="muted" style={{ color: "#b5471f", marginTop: 8 }}>{deleteError}</p>}
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <Button variant="danger" disabled={deleting || confirmText.trim() !== "DELETE"} onClick={deleteMyAccount}>
            {deleting ? t("settings.deleting") : t("settings.deleteTitle")}
          </Button>
          <Button onClick={() => setDeleteOpen(false)}>{t("common.cancel")}</Button>
        </div>
      </Modal>
    </>
  );
}
