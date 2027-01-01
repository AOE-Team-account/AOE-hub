import type { ReactNode } from "react";

const PHRASES = /(AOE Team|AOE 团队|AOE 團隊|aoe\.ai|info@aoe\.name|无法撤销。|無法撤銷。|wavelength, together\.|属于我们频率的世界。|屬於我們頻率的世界。)/g;
const KEEP = new Set([
  "AOE Team",
  "AOE 团队",
  "AOE 團隊",
  "aoe.ai",
  "info@aoe.name",
  "无法撤销。",
  "無法撤銷。",
  "wavelength, together.",
  "属于我们频率的世界。",
  "屬於我們頻率的世界。",
]);

/** Keep the group name, aoe.ai, the Chinese refund close, and the contact
 *  letter closes on one line, as the design does. */
export function nowrapPhrases(text: string): ReactNode {
  return text.split(PHRASES).map((part, i) => {
    if (part === "info@aoe.name") {
      // Split the "@" in its own span so Cloudflare Email Address Obfuscation
      // does not rewrite it or inject /cdn-cgi/.../email-decode.min.js under CSP.
      return (
        <span key={i} style={{ whiteSpace: "nowrap" }}>
          info<span>@</span>aoe.name
        </span>
      );
    }
    return KEEP.has(part) ? (
      <span key={i} style={{ whiteSpace: "nowrap" }}>
        {part}
      </span>
    ) : (
      <span key={i}>{part}</span>
    );
  });
}
