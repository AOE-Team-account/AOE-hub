import type { ReactNode } from "react";

const PHRASES = /(AOE Team|AOE 团队|AOE 團隊|aoe\.ai|无法撤销。|無法撤銷。)/g;
const KEEP = new Set([
  "AOE Team",
  "AOE 团队",
  "AOE 團隊",
  "aoe.ai",
  "无法撤销。",
  "無法撤銷。",
]);

/** Keep the group name, aoe.ai, and the Chinese refund close on one line,
 *  as the design does. The two Chinese phrases occur only in support.good.4.text. */
export function nowrapPhrases(text: string): ReactNode {
  return text.split(PHRASES).map((part, i) =>
    KEEP.has(part) ? (
      <span key={i} style={{ whiteSpace: "nowrap" }}>
        {part}
      </span>
    ) : (
      <span key={i}>{part}</span>
    ),
  );
}
