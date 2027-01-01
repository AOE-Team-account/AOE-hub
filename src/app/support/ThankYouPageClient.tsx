"use client";

import { useAuth } from "@/contexts/AuthContext";
import Link from "next/link";
import { loginUrlWithReturn } from "@/lib/safe-return-path";
import { useLanguage } from "@/contexts/LanguageContext";
import "./support.css";
import { nowrapPhrases } from "./nowrapPhrases";

/** Grown sapling being watered, simplified from taskMNO-html-thankyou-*.html.
 * Same note as HeroArt: geometry follows the design; watercolour filter
 * defs are omitted — re-add verbatim from the design HTML if wanted. */
function ThankYouScene() {
  return (
    <svg viewBox="0 0 420 300" className="ty-scene" aria-hidden="true">
      <circle cx="226" cy="130" r="160" fill="#F6E7B8" fillOpacity="0.45" />
      <ellipse
        cx="250"
        cy="120"
        rx="120"
        ry="92"
        fill="#F2DC98"
        fillOpacity="0.55"
      />
      <ellipse
        cx="170"
        cy="160"
        rx="90"
        ry="70"
        fill="#CDD68E"
        fillOpacity="0.38"
      />
      <path
        d="M70,264 Q140,238 210,254 Q280,238 350,264 Q210,284 70,264Z"
        fill="#B98F5E"
        fillOpacity="0.38"
      />
      <path
        d="M58,266 Q140,236 210,252 Q280,236 362,266"
        stroke="#2E2D27"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
      {/* Sapling stem */}
      <path
        d="M210,252 C206,226 214,200 209,168 C206,138 212,110 210,78"
        stroke="#3F6B4F"
        strokeWidth="4.5"
        fill="none"
        strokeLinecap="round"
      />
      {/* Leaves (pairs up the stem) */}
      <ellipse
        cx="188"
        cy="168"
        rx="16"
        ry="9"
        fill="#A9B84A"
        transform="rotate(-30 188 168)"
      />
      <ellipse
        cx="232"
        cy="150"
        rx="16"
        ry="9"
        fill="#6F9A5C"
        transform="rotate(25 232 150)"
      />
      <ellipse
        cx="190"
        cy="128"
        rx="14"
        ry="8"
        fill="#6F9A5C"
        transform="rotate(-25 190 128)"
      />
      <ellipse
        cx="230"
        cy="112"
        rx="14"
        ry="8"
        fill="#A9B84A"
        transform="rotate(25 230 112)"
      />
      <ellipse
        cx="192"
        cy="94"
        rx="11"
        ry="7"
        fill="#CDD68E"
        transform="rotate(-30 192 94)"
      />
      <ellipse
        cx="228"
        cy="84"
        rx="11"
        ry="7"
        fill="#6F9A5C"
        transform="rotate(25 228 84)"
      />
      <path
        d="M210,78 C201,66 202,52 210,42 C218,52 219,66 210,78Z"
        fill="#CDD68E"
        stroke="#2E2D27"
        strokeWidth="1.7"
      />
    </svg>
  );
}

export default function ThankYouPageClient() {
  // Signed-in only. Guests see a sign-in prompt instead of the thank-you message.
  const { hydrated, status } = useAuth();
  const { t } = useLanguage();
  if (!hydrated) {
    return (
      <div className="scene thankyou-page">
        <p className="muted" role="status">{t("common.loading")}</p>
      </div>
    );
  }
  if (status !== "authed") {
    return (
      <div className="scene thankyou-page">
        <section className="pick guest-signin" aria-labelledby="thankyou-signin-h">
          <div className="guest-signin-card">
            <h1 id="thankyou-signin-h" className="section-h">{t("thankyou.guest.title")}</h1>
            <p>{t("thankyou.guest.text")}</p>
            <Link href={loginUrlWithReturn("/support/thank-you")} className="guest-signin-link">
              {t("support.guest.button")}
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="scene thankyou-page">
      <section className="ty">
        <ThankYouScene />
        {/* Visible heading is "Thank you!" — NOT a receipt title. No amount,
        date, confirmation number, or CRA number anywhere on this page. */}
        <h1>{t("thankyou.h1")}</h1>

        {/* Thank-you text (Job 2): lead, then divider, then paragraphs + sign-off. */}
        <p className="lead">{t("thankyou.lead")}</p>

        <svg viewBox="0 0 360 48" className="divider" aria-hidden="true">
          <path
            d="M6,34 C60,28 110,38 160,33 M200,33 C250,38 300,28 354,34"
            stroke="#2E2D27"
            strokeOpacity="0.45"
            strokeWidth="1.6"
            fill="none"
            strokeLinecap="round"
          />
          <path
            d="M180,36 C179,28 181,20 180,10"
            stroke="#3F6B4F"
            strokeWidth="2.2"
            fill="none"
            strokeLinecap="round"
          />
        </svg>

        <div className="paras">
          <p>{nowrapPhrases(t("thankyou.paras.1"))}</p>
          <p>{nowrapPhrases(t("thankyou.paras.2"))}</p>
        </div>
        <p className="sign">{nowrapPhrases(t("thankyou.sign"))}</p>

        <a href="/" className="btn">
          {t("thankyou.back")}
        </a>
      </section>
    </div>
  );
}
