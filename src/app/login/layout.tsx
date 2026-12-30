import { boardMetadata } from "@/lib/seo/page-metadata-server";

// The browser-tab title follows the visitor's language, like the board pages.
export function generateMetadata() {
  return boardMetadata("login.title");
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
