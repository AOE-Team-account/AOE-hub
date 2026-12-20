"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Renders a clickable mailto: link assembled on the client after mount so SSR HTML
 * never contains a raw "@" or "mailto:" that Cloudflare's Email Address Obfuscation
 * would rewrite into a CSP-blocked /cdn-cgi/l/email-protection script.
 */
export function SafeEmailLink({
  user,
  domain,
  className,
  style,
  ariaLabel,
  children,
}: {
  user: string;
  domain: string;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  children?: ReactNode;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <span className={className} style={style} aria-label={ariaLabel}>
        {children ?? `${user} [at] ${domain}`}
      </span>
    );
  }

  const address = `${user}@${domain}`;
  return (
    <a href={`mailto:${address}`} className={className} style={style} aria-label={ariaLabel}>
      {children ?? address}
    </a>
  );
}
