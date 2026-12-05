import type { Metadata } from "next";

// The "not available in your region" page: no sign-in needed, kept out of
// search results, and not listed in the menu, footer or sitemap.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function BlockedLayout({ children }: { children: React.ReactNode }) {
  return children;
}
