import type { MetadataRoute } from "next";
import { createClient } from "@supabase/supabase-js";
import { isPrivateSite, siteUrl } from "@/lib/site-private";
import { POLICY_SLUGS } from "@/lib/policies/slugs";
import { supabaseUrl, supabaseAnonKey } from "@/lib/supabase/config";
import { buildSitemap, readAllPages, type SitemapRow } from "@/lib/seo/sitemap-entries";

export const dynamic = "force-dynamic";

// Pages anyone can open without an account, plus every post, file and Buzzora
// post a logged-out visitor can see. Empty when SITE_PRIVATE is on (the default
// if unset), and until SITE_URL is set. force-dynamic so this follows the
// process env at request time.

// A plain anonymous client with no cookies: the sitemap always lists what a
// logged-out visitor sees, even when a signed-in member or reviewer asks for it.
// Row security then hides deleted posts, posts of suspended members, and files
// whose upload is not finished. Never the service role.
function anonymousClient() {
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function loadPublicContent() {
  const db = anonymousClient();
  const posts = (board: "experience" | "buzzora") =>
    readAllPages(async (from, to) => {
      const { data, error } = await db
        .from("experience_posts")
        .select("id, created_at")
        .eq("board", board)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to);
      return { data: data as SitemapRow[] | null, error };
    });
  const files = () =>
    readAllPages(async (from, to) => {
      const { data, error } = await db
        .from("file_posts")
        .select("id, created_at, updated_at")
        .eq("upload_status", "ready")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to);
      return { data: data as SitemapRow[] | null, error };
    });
  const [experience, fileRows, buzzora] = await Promise.all([posts("experience"), files(), posts("buzzora")]);
  return { experience, files: fileRows, buzzora };
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemap({ privateSite: isPrivateSite(), base: siteUrl(), policySlugs: POLICY_SLUGS, loadPublicContent });
}
