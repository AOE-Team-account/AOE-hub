"use client";

import Link from "next/link";
import type { ReactNode } from "react";

/** A `.card` that opens its post when clicked. A real <a> (class "card-cover")
 *  is stretched over the whole card, so search engines and "open in new tab"
 *  see a normal link. It is a sibling of the content, never a wrapper, so the
 *  card's own links and buttons (author links, menus, source links) are not
 *  nested inside it; CSS lifts them above the cover so they still work.
 *  The cover link is the card's only keyboard stop for opening the post. */
export function ClickableCard({ href, label, className = "", style, children }: { href: string; label?: string; className?: string; style?: React.CSSProperties; children: ReactNode }) {
  return (
    <div className={`card clickable-card ${className}`.trim()} style={{ cursor: "pointer", ...style }}>
      {children}
      <Link href={href} className="card-cover" aria-label={label || undefined} />
    </div>
  );
}
