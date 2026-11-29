"use client";

import Link from "next/link";
import { useRequireAuthPage } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { LOGO_SRC } from "./placeholders";
import "./support.css";

/** Golden-hour hero wash + hill lines, simplified from the design HTML.
 * Geometry (viewBox, sun, hills, sparkles) follows taskMNO-html-support-*.html.
 * The watercolour filter defs (wc / bloom / soft / ink) are NOT copied here —
 * see the notes at the end; re-add them verbatim from the design HTML if the
 * visual pass wants the exact watercolour texture. */
function HeroArt() {
  return (
    <svg
      className="hero-bg"
      viewBox="0 0 1440 560"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
    >
      <circle cx="720" cy="260" r="360" fill="#F6E7B8" fillOpacity="0.45" />
      <ellipse
        cx="590"
        cy="240"
        rx="230"
        ry="150"
        fill="#CDD68E"
        fillOpacity="0.34"
      />
      <ellipse
        cx="790"
        cy="200"
        rx="260"
        ry="160"
        fill="#F2DC98"
        fillOpacity="0.5"
      />
      <ellipse
        cx="905"
        cy="270"
        rx="120"
        ry="90"
        fill="#C9DCEC"
        fillOpacity="0.38"
      />
      <path
        d="M-80,478 C200,430 430,446 720,456 C1010,446 1240,428 1520,476 L1520,560 L-80,560Z"
        fill="#E1E8CF"
        fillOpacity="0.95"
      />
      <path
        d="M-80,508 C260,480 520,494 760,500 C1000,492 1220,478 1520,506 L1520,560 L-80,560Z"
        fill="#D6E0C0"
        fillOpacity="0.7"
      />
      <ellipse
        cx="722"
        cy="470"
        rx="270"
        ry="20"
        fill="#B98F5E"
        fillOpacity="0.22"
      />
      <ellipse
        cx="722"
        cy="476"
        rx="330"
        ry="26"
        fill="#F2DC98"
        fillOpacity="0.45"
      />
      <path
        d="M120,482 C290,456 420,458 512,462 M926,456 C1030,450 1170,452 1320,478"
        stroke="#2E2D27"
        strokeOpacity="0.38"
        strokeWidth="1.7"
        fill="none"
        strokeLinecap="round"
      />
      <path
        transform="translate(470,190) scale(1.2)"
        d="M0,-7 C1,-2 2,-1 7,0 C2,1 1,2 0,7 C-1,2 -2,1 -7,0 C-2,-1 -1,-2 0,-7Z"
        fill="#E2BC52"
        opacity="0.9"
      />
      <path
        transform="translate(1000,160) scale(1.0)"
        d="M0,-7 C1,-2 2,-1 7,0 C2,1 1,2 0,7 C-1,2 -2,1 -7,0 C-2,-1 -1,-2 0,-7Z"
        fill="#E2BC52"
        opacity="0.9"
      />
    </svg>
  );
}

/** Vine divider, geometry from the design HTML (filters omitted — see notes). */
function VineDivider() {
  return (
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
      <path
        d="M168,37 Q174,31 180,35 Q186,31 192,37 Q180,41 168,37Z"
        fill="#B98F5E"
        fillOpacity="0.35"
      />
    </svg>
  );
}

export default function SupportPageClient() {
  // Signed-in only: guests are redirected to "/" once auth has hydrated.
  const ready = useRequireAuthPage("/");
  const { t } = useLanguage();
  if (!ready) return null;

  return (
    <div className="scene support-page">
      {/* Back control goes to Settings, per the page rules. */}
      <Link href="/settings" className="back">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        {t("support.back")}
      </Link>

      {/* Logo in the landscape. Plain <img> (not next/image): the replacement
logo file will have unknown dimensions, and the CSS sizes it. */}
      <div className="hero">
        <HeroArt />
        {/* [PLACEHOLDER: bigger logo file] — see placeholders.ts LOGO_SRC. */}
        {/* Plain <img> is deliberate: replacement logo size is unknown. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="logo"
          src={LOGO_SRC}
          alt={t("support.logoAlt")}
          width={501}
          height={404}
        />
      </div>

      <section className="intro">
        <p className="eyebrow">{t("support.eyebrow")}</p>
        <h1>{t("support.h1")}</h1>
      </section>

      {/* ==== Empty inner slots — Job 2 (Task N) fills these. ==== */}
      {/* TODO (Job 2): letter — support.hi, support.letter (4 paras), support.sign ("— AOE Team", keep "AOE Team" on one line). */}
      <section
        className="support-slot"
        data-slot="letter"
        aria-label="Letter slot"
      >
        <p className="todo">[TODO — Job 2: letter]</p>
      </section>

      <VineDivider />

      {/* TODO (Job 2): "Good to know" — support.good_h + support.good (7 items, leaf bullets). */}
      <section
        className="support-slot"
        data-slot="good-to-know"
        aria-label="Good to know slot"
      >
        <p className="todo">[TODO — Job 2: Good to know]</p>
      </section>

      <VineDivider />

      {/* TODO (Job 2): gift picker — 18+ checkbox (support.age), gift tiles
(support.tiles), PayPal CTA (support.cta, href = PAYPAL_ME_URL).
Do NOT implement the checkbox / tiles / CTA in this job. */}
      <section
        className="support-slot"
        data-slot="gift-picker"
        aria-label="Gift picker slot"
      >
        <p className="todo">
          [TODO — Job 2: 18+ checkbox, gift tiles, PayPal button]
        </p>
      </section>

      {/* TODO (Job 2): crypto band — support.crypto_h, support.crypto_intro,
wallet rows + Copy buttons, warning + facts. Wavy hill top (.band-top)
and band styles are already in support.css. */}
      <section
        className="support-slot"
        data-slot="crypto-band"
        aria-label="Crypto band slot"
      >
        <p className="todo">[TODO — Job 2: crypto band]</p>
      </section>
      {/* ==== End of Job 2 slots. ==== */}

      {/* No local footer here: the site's global TopBar / Footer come from the
app layout and are NOT re-rendered or edited by this page. */}
    </div>
  );
}
