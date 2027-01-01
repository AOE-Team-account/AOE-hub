"use client";

import type { ReactNode } from "react";
import { useTheme } from "@/contexts/ThemeContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { TopBar } from "./TopBar";
import { AccountDeletedNotice } from "./AccountDeletedNotice";
import { SignInModal } from "./SignInModal";
import { ReportModal } from "./ReportModal";
import { ReportSentToast } from "./ReportSentToast";
import { RoleMessageModal } from "./RoleMessageModal";
import { LanguageSync } from "./LanguageSync";
import { UiLanguageFill } from "./UiLanguageFill";
import { StandingBanner } from "./StandingBanner";
import { Footer } from "./Footer";
import { NavigationProgress } from "./NavigationProgress";
import { CookieNotice } from "./CookieNotice";
import { PolicyGate } from "./PolicyGate";
import { A11yFixes } from "./A11yFixes";
import { AiFab } from "@/components/ai/AiFab";
import { WeatherLayer } from "./WeatherLayer";

export function AppShell({ children }: { children: ReactNode }) {
  const { textZoom } = useTheme();
  const { t } = useLanguage();

  return (
    <div id="app-root" className="app">
      <NavigationProgress />
      {/* Text-size scaling is scoped to this wrapper only — see the note in
          globals.css on why it must not reach the AI FAB / modals below. */}
      <a href="#main-content" className="skip-link">{t("a11y.skip")}</a>
      <WeatherLayer />
      <div style={textZoom !== 1 ? { zoom: textZoom } : undefined}>
        <TopBar />
        <StandingBanner />
        <AccountDeletedNotice />
        <main id="main-content" className="shell page-body" tabIndex={-1}>{children}</main>
        <div className="shell"><Footer /></div>
      </div>

      <AiFab />
      <SignInModal />
      <ReportModal />
      <ReportSentToast />
      <RoleMessageModal />
      <CookieNotice />
      <PolicyGate />
      <A11yFixes />
      <LanguageSync />
      <UiLanguageFill />
    </div>
  );
}
