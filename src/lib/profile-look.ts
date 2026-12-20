import type { CSSProperties } from "react";

// The cosmetic profile look (frame, background, post font): open to every
// account, never changes what anyone may do.
export const FRAME_CODES = ["none", "gold", "leaf", "sky", "double", "rose", "aurora", "custom"] as const;
export const BUILTIN_FRAME_CODES = ["none", "gold", "leaf", "sky", "double", "rose", "aurora"] as const;
export const BACKGROUND_CODES = ["none", "paper", "sage", "night"] as const;
export const FONT_CODES = ["default", "serif", "rounded", "mono"] as const;

export const FRAME_SHADOW: Record<string, string> = {
  none: "none",
  gold: "0 0 0 2px #fffdf5, 0 0 0 5px #d9a036, 0 3px 10px rgba(217,160,54,0.35)",
  leaf: "0 0 0 2px #f6fbf7, 0 0 0 5px #2e8b57, 0 3px 10px rgba(46,139,87,0.32)",
  sky: "0 0 0 2px #f4f9ff, 0 0 0 5px #3888d8, 0 3px 10px rgba(56,136,216,0.32)",
  double: "0 0 0 2px #fffdf5, 0 0 0 4.5px #c58a24, 0 0 0 6.5px #fff7e0, 0 0 0 8.5px #8e5d10",
  rose: "0 0 0 2px #fff6f8, 0 0 0 5px #e05a84, 0 3px 10px rgba(224,90,132,0.34)",
  aurora: "0 0 0 2px #f7f4ff, 0 0 0 5px #7c5ce6, 0 3px 12px rgba(124,92,230,0.38)",
  custom: "none",
};

/** Returns the CSS ring class for decorative gradient/halo avatar rings. */
export function frameRingClass(frame?: string): string {
  const f = frame ?? "none";
  if (f === "none" || f === "custom") return "";
  if ((BUILTIN_FRAME_CODES as readonly string[]).includes(f)) return `avatar-ring-${f}`;
  return "";
}

export const BACKGROUNDS: Record<string, { bg: string; color: string; border: string } | null> = {
  none: null,
  paper: { bg: "#f5ecda", color: "#2b2418", border: "#d8c7a3" },
  sage: { bg: "#dfece0", color: "#1d2e20", border: "#b3ceb6" },
  night: { bg: "#1f2940", color: "#f4f6fb", border: "#39486b" },
};
export const FONTS: Record<string, string> = {
  default: "",
  serif: "Georgia, 'Times New Roman', serif",
  rounded: "'Trebuchet MS', 'Segoe UI', sans-serif",
  mono: "ui-monospace, Menlo, Consolas, monospace",
};

/** Background and font for a card or header that shows someone's content. */
export function lookStyle(look: { background?: string; postFont?: string }, withBackground = true): CSSProperties {
  const style: CSSProperties = {};
  const bg = BACKGROUNDS[look.background ?? "none"];
  if (withBackground && bg) {
    style.background = bg.bg;
    style.color = bg.color;
    style.borderColor = bg.border;
  }
  const font = FONTS[look.postFont ?? "default"];
  if (font) style.fontFamily = font;
  return style;
}

export function lookBackgroundStyle(look: { background?: string }): CSSProperties {
  return lookStyle({ background: look.background });
}

export function fontStyle(look: { postFont?: string }): CSSProperties {
  const font = FONTS[look.postFont ?? "default"];
  return font ? { fontFamily: font } : {};
}
