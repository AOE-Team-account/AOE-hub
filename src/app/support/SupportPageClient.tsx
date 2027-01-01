"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlWithReturn } from "@/lib/safe-return-path";
import { useLanguage } from "@/contexts/LanguageContext";
import { LOGO_SRC, PAYPAL_ME_URL, SHOW_TRON_ROW, WALLET_ADDRESS, WALLET_HOLDER } from "./placeholders";
import "./support.css";
import { nowrapPhrases } from "./nowrapPhrases";

function sanitizeAmount(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot === -1) return cleaned;
  return cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, "");
}

// PayPal.Me accepts the amount and currency at the end of the link: /5USD, /10CAD.
// Since Dec 17, 2026 the giver picks US$ (the default) or CA$ above the tiles, and every
// tile and the own-amount box use that currency. With no amount chosen, the plain link is used.
export type GiftCurrency = "USD" | "CAD";
export const CURRENCY_SIGN: Record<GiftCurrency, string> = { USD: "US$", CAD: "CA$" };
const TILE_AMOUNTS: Record<number, number> = { 1: 5, 2: 10, 3: 20 };
function paypalHref(selected: number | null, customAmount: string, currency: GiftCurrency): string {
  if (!PAYPAL_ME_URL.startsWith("https://www.paypal.com/paypalme/")) return PAYPAL_ME_URL;
  const base = PAYPAL_ME_URL.replace(/\/+$/, "");
  if (selected !== null && TILE_AMOUNTS[selected]) return `${base}/${TILE_AMOUNTS[selected]}${currency}`;
  if (selected === 4) {
    const n = Number(customAmount);
    if (customAmount && Number.isFinite(n) && n > 0) return `${base}/${n}${currency}`;
  }
  return base;
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </svg>
  );
}

/** Leaf bullet for "Good to know" (design: .leafb). Simplified, no filters. */
function LeafBullet() {
  return (
    <svg viewBox="0 0 30 24" className="leafb" aria-hidden="true">
      <g transform="translate(3,15) rotate(-24)">
        <path
          d="M0,0 C6,-11 20,-11 26,-2 C19,6 7,7 0,0Z"
          fill="#A9B84A"
          fillOpacity="0.85"
        />
        <path
          d="M0,0 C6,-11 20,-11 26,-2 C19,6 7,7 0,0Z"
          fill="none"
          stroke="#3F6B4F"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M1,0 Q10,-3 18,-1.5"
          stroke="#3F6B4F"
          strokeWidth="1.1"
          fill="none"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

/** Warning droplet for the crypto warn box. Simplified, no filters. */
function WarnIcon() {
  return (
    <svg viewBox="0 0 34 34" aria-hidden="true">
      <path
        d="M17,3 C22,11 28,17 28,23 C28,29 23,32 17,32 C11,32 6,29 6,23 C6,17 12,11 17,3Z"
        fill="#E2BC52"
        fillOpacity="0.55"
        stroke="#7A5A0E"
        strokeWidth="1.8"
      />
      <path
        d="M17,13 L17,22"
        stroke="#5E4508"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="17" cy="26.5" r="1.7" fill="#5E4508" />
    </svg>
  );
}

/** Hand-drawn tile frame (Job 1 CSS: .tile > .frame). Same path as the design;
 * gold wash + green stroke when selected. */
function TileFrame({ selected }: { selected: boolean }) {
  return (
    <svg
      className="frame"
      viewBox="0 0 200 230"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {selected && (
        <rect
          x="14"
          y="14"
          width="172"
          height="202"
          rx="26"
          fill="#F6E7B8"
          fillOpacity="0.95"
        />
      )}
      <path
        d="M28,4.5 C70,3 130,5.5 172,4 C190,4.5 196,12 195.5,28 C197,80 194.5,150 196,202 C195,219 188,226 171,225.5 C120,227 75,224.5 29,226 C11,225 4,218 4.5,201 C3,150 5.5,80 4,29 C5,11 12,4 28,4.5Z"
        fill="none"
        stroke={selected ? "#3F6B4F" : "#868a7c"}
        strokeWidth={selected ? 2.6 : 1.5}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Simplified tile pictures (no watercolour filters — same approach as Job 1's
 * simplified hero / divider SVGs). Drop in the verbatim design
 * <svg class="illus"> blocks if the visual pass wants the exact artwork. */
function SeedArt() {
  return (
    <svg viewBox="0 0 160 136" className="illus" aria-hidden="true">
      <ellipse
        cx="80"
        cy="70"
        rx="46"
        ry="41"
        fill="#F2DC98"
        fillOpacity="0.55"
      />
      <path
        d="M18,112 Q49,98 80,106 Q111,98 142,112 Q80,121 18,112Z"
        fill="#B98F5E"
        fillOpacity="0.42"
      />
      <path
        d="M14,113 Q49,97 80,105 Q111,97 146,113"
        stroke="#2E2D27"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
      />
      <g transform="rotate(-28 80 96)">
        <ellipse
          cx="80"
          cy="96"
          rx="11"
          ry="16"
          fill="#B98F5E"
          fillOpacity="0.85"
        />
        <ellipse
          cx="80"
          cy="96"
          rx="11"
          ry="16"
          fill="none"
          stroke="#2E2D27"
          strokeWidth="2"
        />
      </g>
    </svg>
  );
}

function SproutArt() {
  return (
    <svg viewBox="0 0 160 136" className="illus" aria-hidden="true">
      <ellipse
        cx="80"
        cy="66"
        rx="48"
        ry="43"
        fill="#F2DC98"
        fillOpacity="0.55"
      />
      <path
        d="M18,112 Q49,98 80,106 Q111,98 142,112 Q80,121 18,112Z"
        fill="#B98F5E"
        fillOpacity="0.42"
      />
      <path
        d="M14,113 Q49,97 80,105 Q111,97 146,113"
        stroke="#2E2D27"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M80,105 C79,92 82,80 80,64"
        stroke="#3F6B4F"
        strokeWidth="3.2"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M80,80 C74,70 62,66 54,70 C60,80 70,84 80,80Z"
        fill="#A9B84A"
        fillOpacity="0.8"
        stroke="#2E2D27"
        strokeWidth="1.5"
      />
      <path
        d="M80,70 C86,60 98,56 106,60 C100,70 90,74 80,70Z"
        fill="#6F9A5C"
        fillOpacity="0.75"
        stroke="#2E2D27"
        strokeWidth="1.5"
      />
      <path
        d="M80,64 C74,56 75,46 80,40 C85,46 86,56 80,64Z"
        fill="#CDD68E"
        fillOpacity="0.9"
        stroke="#2E2D27"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function TreeArt() {
  return (
    <svg viewBox="0 0 160 136" className="illus" aria-hidden="true">
      <ellipse
        cx="84"
        cy="54"
        rx="54"
        ry="49"
        fill="#F2DC98"
        fillOpacity="0.55"
      />
      <path
        d="M18,112 Q49,98 80,106 Q111,98 142,112 Q80,121 18,112Z"
        fill="#B98F5E"
        fillOpacity="0.42"
      />
      <path
        d="M14,113 Q49,97 80,105 Q111,97 146,113"
        stroke="#2E2D27"
        strokeWidth="2.4"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M76,106 C78,92 77,82 78,70 L86,70 C85,82 84,92 86,106Z"
        fill="#8E6B45"
        fillOpacity="0.75"
      />
      <path
        d="M80,24 C92,16 108,22 110,34 C122,36 128,50 120,60 C124,72 110,82 98,76 C92,84 76,84 70,76 C58,82 42,74 46,62 C36,52 42,36 56,36 C58,24 70,18 80,24Z"
        fill="#6F9A5C"
        fillOpacity="0.55"
        stroke="#2E2D27"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M58,44 C62,30 82,24 94,32 C104,28 112,38 108,48 C98,56 72,58 58,44Z"
        fill="#A9B84A"
        fillOpacity="0.6"
      />
    </svg>
  );
}

function CanArt() {
  return (
    <svg viewBox="0 0 160 136" className="illus" aria-hidden="true">
      <ellipse
        cx="80"
        cy="72"
        rx="50"
        ry="45"
        fill="#C9DCEC"
        fillOpacity="0.55"
      />
      <g transform="rotate(-12 80 80) translate(-6,4)">
        <path
          d="M48,60 C48,56 100,56 100,60 L96,102 Q74,110 52,102Z"
          fill="#8FB3D6"
          fillOpacity="0.62"
          stroke="#2E2D27"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M54,64 L68,64 L66,98 Q59,99 56,97Z"
          fill="#EEF4F8"
          fillOpacity="0.75"
        />
        <path
          d="M98,78 C108,72 118,64 126,54 L131,58 C124,70 112,82 99,90Z"
          fill="#8FB3D6"
          fillOpacity="0.55"
        />
        <ellipse
          cx="130"
          cy="54"
          rx="7"
          ry="5"
          transform="rotate(-40 130 54)"
          fill="#E2BC52"
          fillOpacity="0.85"
          stroke="#2E2D27"
          strokeWidth="1.8"
        />
        <path
          d="M48,72 C34,70 32,94 50,94"
          fill="none"
          stroke="#E2BC52"
          strokeWidth="5"
          strokeOpacity="0.85"
          strokeLinecap="round"
        />
      </g>
      <path
        transform="translate(140,74) scale(1.0)"
        d="M0,0 C3,6 5,9 2,12 C-1,14 -4,11 -2,6Z"
        fill="#8FB3D6"
        fillOpacity="0.8"
      />
      <path
        transform="translate(134,92) scale(0.9)"
        d="M0,0 C3,6 5,9 2,12 C-1,14 -4,11 -2,6Z"
        fill="#8FB3D6"
        fillOpacity="0.8"
      />
      <path
        transform="translate(146,98) scale(0.75)"
        d="M0,0 C3,6 5,9 2,12 C-1,14 -4,11 -2,6Z"
        fill="#8FB3D6"
        fillOpacity="0.7"
      />
    </svg>
  );
}

/** Small drifting leaf beside the letter (design: .drift.d1 / .d2). */
function DriftLeaf({ side }: { side: "d1" | "d2" }) {
  return (
    <div className={`drift ${side}`} aria-hidden="true">
      <svg viewBox="0 0 70 50" className="drift-svg">
        <path
          d="M10,30 C16,19 30,19 36,28 C29,36 17,37 10,30Z"
          fill="#A9B84A"
          fillOpacity="0.8"
        />
        <path
          d="M10,30 C16,19 30,19 36,28 C29,36 17,37 10,30Z"
          fill="none"
          stroke="#2E2D27"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

/** Golden-hour hero wash + hill lines, simplified from the design HTML.
 * Geometry (viewBox, sun, hills, sparkles) follows taskMNO-html-support-*.html.
 * The watercolour filter defs (wc / bloom / soft / ink) are NOT copied here —
 * see Job 1's notes; re-add them verbatim from the design HTML if the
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

export default function SupportPageClient({ initialSignedIn = false }: { initialSignedIn?: boolean }) {
  // Everyone can read this page. Only signed-in members can confirm they are 18+
  // and see the ways to give. The server says only whether there is a session.
  const { hydrated, status } = useAuth();
  const member = hydrated ? status === "authed" : initialSignedIn;
  const { t } = useLanguage();

  // The 18+ checkbox gates everything below it. Unticked (initial state):
  // no tile selected, CTA disabled, Copy buttons disabled, hints shown.
  const [ageOk, setAgeOk] = useState(false);
  const [ageFocus, setAgeFocus] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [customAmount, setCustomAmount] = useState("");
  // US$ or CA$, chosen above the tiles. Kept on this page only (not saved anywhere).
  const [currency, setCurrency] = useState<GiftCurrency>("USD");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // Shown under a row when BOTH copy methods fail: the address text has been
  // selected on the page for manual copy, and this key's message says so.
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Address lines, for the manual-copy fallback (select the visible text).
  const addrRefs = useRef<Record<string, HTMLSpanElement | null>>({});

  function toggleAge() {
    if (!member) return;
    if (ageOk) {
      // Unticking locks everything again and clears the selection, so the
      // unticked state shows no tile selected, and clears any "Copied" label.
      setAgeOk(false);
      setSelected(null);
      setCopiedKey(null);
      setCopyFailedKey(null);
    } else {
      setAgeOk(true);
      // The design's ticked mockup has "A sprout" (CA$10) selected by default.
      if (selected === null) setSelected(2);
    }
  }

  function pickTile(n: number) {
    if (!member || !ageOk) return;
    setSelected(n);
  }

  async function copyAddress(address: string, key: string) {
    if (!member || !ageOk) return;
    // 1) Clipboard API. 2) Fallback: hidden textarea + document.execCommand.
    // 3) If both fail, select the address text already shown on the page so
    // the user can copy it by hand (Cmd/Ctrl+C). The address is always
    // visible in the .v line, so manual copy is always possible — and the
    // support.copyFailed note rendered under the box now says so on screen.
    let ok = false;
    try {
      await navigator.clipboard.writeText(address);
      ok = true;
    } catch {
      // Clipboard API unavailable or denied (e.g. insecure context) — fall through.
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = address;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedKey(key);
      setCopyFailedKey(null);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 2000);
    } else {
      const el = addrRefs.current[key];
      if (el) {
        const sel = window.getSelection();
        sel?.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel?.addRange(range);
      }
      setCopiedKey(null);
      setCopyFailedKey(key);
    }
  }

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const goodItems = [
    { title: t("support.good.1.title"), text: t("support.good.1.text") },
    { title: t("support.good.2.title"), text: t("support.good.2.text") },
    { title: t("support.good.3.title"), text: t("support.good.3.text") },
    { title: t("support.good.4.title"), text: t("support.good.4.text") },
    { title: t("support.good.5.title"), text: t("support.good.5.text") },
    { title: t("support.good.6.title"), text: t("support.good.6.text") },
    { title: t("support.good.7.title"), text: t("support.good.7.text") },
  ];

  const tiles = [
    {
      n: 1,
      name: t("support.tiles.1.name"),
      amount: t("support.give", { amount: CURRENCY_SIGN[currency] + TILE_AMOUNTS[1] }),
    },
    {
      n: 2,
      name: t("support.tiles.2.name"),
      amount: t("support.give", { amount: CURRENCY_SIGN[currency] + TILE_AMOUNTS[2] }),
    },
    {
      n: 3,
      name: t("support.tiles.3.name"),
      amount: t("support.give", { amount: CURRENCY_SIGN[currency] + TILE_AMOUNTS[3] }),
    },
    { n: 4, name: t("support.tiles.4.name"), amount: null as string | null },
  ];

  const facts = [
    {
      title: t("support.facts.1.title") as string | null,
      text: t("support.facts.1.text"),
    },
    {
      title: t("support.facts.2.title") as string | null,
      text: t("support.facts.2.text"),
    },
    {
      title: t("support.facts.3.title") as string | null,
      text: t("support.facts.3.text"),
    },
    {
      title: t("support.facts.4.title") as string | null,
      text: t("support.facts.4.text"),
    },
    // Fact 5 has no title in the source strings (empty) — no title key exists.
    { title: null as string | null, text: t("support.facts.5.text") },
  ];

  const rows: {
    key: string;
    coin: string;
    network: string;
    address: string;
    note: string | null;
  }[] = [
    {
      key: "usdc-sol",
      coin: t("support.rows.1.coin"),
      network: t("support.rows.1.network"),
      address: WALLET_ADDRESS,
      note: null,
    },
    {
      key: "usdt-sol",
      coin: t("support.rows.2.coin"),
      network: t("support.rows.2.network"),
      address: WALLET_ADDRESS,
      note: null,
    },
    // Tron row renders ONLY when SHOW_TRON_ROW is true; when false it is not
    // rendered at all (no blank address). Greppable switch in placeholders.ts.
    ...(SHOW_TRON_ROW
      ? [
          {
            key: "usdt-tron",
            coin: t("support.rows.3.coin"),
            network: t("support.rows.3.network"),
            address: t("support.rows.3.address"),
            note: t("support.rows.3.note"),
          },
        ]
      : []),
  ];

  return (
    <div className="scene support-page">
      {/* Members go back to Settings, per the page rules. Guests go to the public board. */}
      <Link href={member ? "/settings" : "/experience"} className="back">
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
        {member ? t("support.back") : t("tabs.experience")}
      </Link>

      {/* Logo in the landscape. Plain <img> (not next/image): the replacement
      logo file will have unknown dimensions, and the CSS sizes it. */}
      <div className="hero">
        <HeroArt />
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

      {/* ==== Letter (Job 2) ==== */}
      <div className="letter">
        <DriftLeaf side="d1" />
        <DriftLeaf side="d2" />
        <p className="hi">{t("support.letter.hi")}</p>
        <p className="l">{nowrapPhrases(t("support.letter.1"))}</p>
        <p className="l">{nowrapPhrases(t("support.letter.2"))}</p>
        <p className="l">{nowrapPhrases(t("support.letter.3"))}</p>
        <p className="l">{nowrapPhrases(t("support.letter.4"))}</p>
        <p className="sign">{nowrapPhrases(t("support.letter.sign"))}</p>
      </div>

      <VineDivider />

      {/* ==== Good to know (Job 2): 7 items, bold title + text, leaf bullets. ==== */}
      <section className="good" aria-labelledby="good-h">
        <h2 id="good-h" className="section-h">
          {t("support.good.h")}
        </h2>
        <ul>
          {goodItems.map((item, i) => (
            <li key={i}>
              <LeafBullet />
              <p>
                <b>{item.title}</b> {nowrapPhrases(item.text)}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <VineDivider />

      {member ? (
        <>
      {/* ==== Gift picker (Job 2). Unticked: section has .is-locked, tiles get
      aria-disabled="true" and none is selected, CTA gets aria-disabled="true"
      and has no href. Ticked: tiles selectable, CTA is a link to PAYPAL_ME_URL. ==== */}
      <section
        className={`pick${ageOk ? "" : " is-locked"}`}
        aria-labelledby="pick-h"
      >
        <h2 id="pick-h" className="section-h">
          {t("support.pick.h")}
        </h2>
        <button
          type="button"
          className={`age${ageOk ? " is-on" : ""}${ageFocus ? " is-focus" : ""}`}
          role="checkbox"
          aria-checked={ageOk}
          onClick={toggleAge}
          onFocus={() => setAgeFocus(true)}
          onBlur={() => setAgeFocus(false)}
        >
          <span className="box">
            <CheckIcon />
          </span>
          <span className="txt">{t("support.age")}</span>
        </button>
        {!ageOk && <p className="locked">{t("support.locked")}</p>}
        <div className="currency" role="radiogroup" aria-label={t("support.currency.label")}>
          <span className="currency-label" aria-hidden="true">{t("support.currency.label")}</span>
          {(["USD", "CAD"] as const).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={currency === c} className={"currency-btn" + (currency === c ? " is-on" : "")} onClick={() => setCurrency(c)}>
              {t(c === "USD" ? "support.currency.usd" : "support.currency.cad")}
            </button>
          ))}
        </div>
        <div className="tiles" role="radiogroup" aria-labelledby="pick-h">
          {tiles.map((tile) => {
            const isSelected = ageOk && selected === tile.n;
            return (
              <div
                key={tile.n}
                className={`tile${isSelected ? " is-selected" : ""}`}
                role="radio"
                aria-checked={isSelected}
                aria-disabled={ageOk ? undefined : true}
                tabIndex={ageOk ? 0 : -1}
                onClick={() => pickTile(tile.n)}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && ageOk) {
                    e.preventDefault();
                    pickTile(tile.n);
                  }
                }}
              >
                <TileFrame selected={isSelected} />
                <span className="tick">
                  <CheckIcon />
                </span>
                {tile.n === 1 && <SeedArt />}
                {tile.n === 2 && <SproutArt />}
                {tile.n === 3 && <TreeArt />}
                {tile.n === 4 && <CanArt />}
                <p className="name">{tile.n === 4 ? <label htmlFor="support-custom-amount">{tile.name}</label> : tile.name}</p>
                {tile.n < 4 ? (
                  <p className="amt">{tile.amount}</p>
                ) : (
                  <div className="own">
                    <span className="pre">{CURRENCY_SIGN[currency]}</span>
                    <input
                      id="support-custom-amount"
                      name="customAmount"
                      className="val"
                      type="text"
                      inputMode="decimal"
                      placeholder={t("support.own.ph")}
                      aria-label={t("support.tiles.4.name")}
                      value={customAmount}
                      disabled={!ageOk}
                      onChange={(e) => {
                        if (!ageOk) return;
                        setCustomAmount(sanitizeAmount(e.target.value));
                        setSelected(4);
                      }}
                      onKeyDown={(e) => e.stopPropagation()}
                      onFocus={() => {
                        if (ageOk) setSelected(4);
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="names-note">{nowrapPhrases(t("support.namesNote"))}</p>
        {/* PayPal CTA links to PAYPAL_ME_URL plus the chosen amount (see paypalHref, Dec 17, 2026).
        It opens in a new tab so the support page stays open. */}
        <a
          className="cta"
          href={
            member && ageOk && !PAYPAL_ME_URL.includes("[PLACEHOLDER:")
              ? paypalHref(selected, customAmount, currency)
              : undefined
          }
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={ageOk ? undefined : true}
          tabIndex={ageOk ? undefined : -1}
          onClick={
            member && ageOk && !PAYPAL_ME_URL.includes("[PLACEHOLDER:")
              ? undefined
              : (e) => e.preventDefault()
          }
        >
          {t("support.cta")}
        </a>
        <p className="cta-note">{t("support.ctaNote")}</p>
      </section>

      {/* ==== Crypto band (Job 2). Unticked: section has .is-locked, Copy
      buttons get .is-off + aria-disabled="true" + disabled, and the
      copy-locked hint shows. Ticked: Copy buttons copy the address. ==== */}
      <section
        className={`band${ageOk ? "" : " is-locked"}`}
        aria-labelledby="crypto-h"
      >
        <svg
          className="band-top"
          viewBox="0 0 1440 40"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d="M0,26 C240,8 480,30 720,20 C960,10 1200,30 1440,16 L1440,40 L0,40Z"
            fill="#ECF0E4"
          />
        </svg>
        <div className="band-body">
          <div className="band-inner">
            <h3 id="crypto-h">
              {t("support.crypto.h")}{" "}
              <span className="tag">{t("support.crypto.tag")}</span>
            </h3>
            <p className="intro-p">
              {nowrapPhrases(t("support.crypto.intro"))}
            </p>
            <p className="age-note">{t("support.crypto.ageNote")}</p>
            <div className="band-grid">
              <div>
                <p className="small">
                  <b>{t("support.wallet.label")}</b>{" "}
                  {nowrapPhrases(t("support.wallet.text", { holder: WALLET_HOLDER }))}
                </p>
                <p className="small" style={{ marginTop: 14 }}>
                  <b>{t("support.sendOnly")}</b>
                </p>
                {!ageOk && (
                  <p className="copy-locked">{t("support.copyLocked")}</p>
                )}
                {rows.map((row) => (
                  <div className="addr" key={row.key}>
                    <p className="lab">
                      {row.coin} <span className="net">{row.network}</span>
                    </p>
                    <div className="box">
                      <span
                        className="v"
                        ref={(el) => {
                          addrRefs.current[row.key] = el;
                        }}
                      >
                        {/* Still-empty address blanks stay visibly marked,
                        as in the design (yellow .todo). Real addresses
                        render as plain text and wrap normally. */}
                        {row.address.includes("[PLACEHOLDER:") ? (
                          <span className="todo">{row.address}</span>
                        ) : (
                          row.address
                        )}
                      </span>
                      <button
                        type="button"
                        className={`copy${ageOk ? "" : " is-off"}${copiedKey === row.key ? " is-copied" : ""}`}
                        aria-disabled={ageOk ? undefined : true}
                        aria-live="polite"
                        disabled={!ageOk}
                        onClick={() => copyAddress(row.address, row.key)}
                      >
                        <CopyIcon />
                        {copiedKey === row.key
                          ? t("support.copied")
                          : t("support.copy")}
                      </button>
                    </div>
                    {copyFailedKey === row.key && (
                      <p className="copy-failed" role="status">
                        {t("support.copyFailed")}
                      </p>
                    )}
                    {row.note && (
                      <p className="only">{nowrapPhrases(row.note)}</p>
                    )}
                  </div>
                ))}
              </div>
              <div>
                <div className="warn" role="note">
                  <WarnIcon />
                  <div>
                    <h4>{t("support.warn.h")}</h4>
                    <p>{nowrapPhrases(t("support.warn.text"))}</p>
                  </div>
                </div>
                <ul className="facts">
                  {facts.map((fact, i) => (
                    <li key={i}>
                      <span className="dot" />
                      <span>
                        {fact.title && (
                          <>
                            <b>{fact.title}</b>{" "}
                          </>
                        )}
                        {nowrapPhrases(fact.text)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            {/* No .links row here: Terms / Privacy live in the site's global
            footer (Job 1 dropped the design's site-chrome rows). */}
          </div>
        </div>
      </section>

        </>
      ) : (
        <section className="pick guest-signin" aria-labelledby="guest-signin-h">
          <div className="guest-signin-card">
            <h2 id="guest-signin-h" className="section-h">{t("support.guest.title")}</h2>
            <p>{t("support.guest.text")}</p>
            <Link href={loginUrlWithReturn("/support")} className="guest-signin-link">
              {t("support.guest.button")}
            </Link>
          </div>
        </section>
      )}

      {/* No local footer here: the site's global TopBar / Footer come from the
      app layout and are NOT re-rendered or edited by this page. */}
    </div>
  );
}
