import type { Metadata } from "next";
import { getViewerId } from "@/lib/auth/viewer";
import { createClient } from "@/lib/supabase/server";
import SupportPageClient from "./SupportPageClient";

export const metadata: Metadata = {
  title: "Water a seed · Optional support · AOEhub",
};

export const dynamic = "force-dynamic";

// Public page: guests and members both get it from the server right away.
export default async function SupportPage() {
  let signedIn = false;
  try {
    signedIn = Boolean(await getViewerId(await createClient()));
  } catch {
    signedIn = false;
  }
  // Only a yes/no goes to the browser, never the member's profile or id.
  return <SupportPageClient initialSignedIn={signedIn} />;
}
