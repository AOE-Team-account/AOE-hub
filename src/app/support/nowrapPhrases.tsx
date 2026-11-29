import type { ReactNode } from "react";

const PHRASES = /(AOE Team|AOE 团队|AOE 團隊|aoe\.ai)/g;
const KEEP = new Set(["AOE Team", "AOE 团队", "AOE 團隊", "aoe.ai"]);

/** Keep the group name and aoe.ai on one line, as the design does. */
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
