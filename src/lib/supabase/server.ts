import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { supabaseUrl, supabaseAnonKey } from "./config";
import { forwardedForOptions } from "@/lib/client-ip";

// For use in Server Components, Server Actions, and Route Handlers. Create
// a new one per request — never share/cache an instance across requests.
export async function createClient() {
  const cookieStore = await cookies();
  // Tells Supabase Auth the real visitor address (Sb-Forwarded-For), so its
  // sign-in rate limits count each visitor, not our server as one person.
  // Adds nothing when the visitor address can't be known safely.
  const ipOptions = forwardedForOptions(await headers());

  return createServerClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      ...ipOptions,
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // Called from a Server Component during render, where cookies
            // can't be written — harmless as long as proxy.ts (below) is
            // also refreshing the session on every request.
          }
        },
      },
    }
  );
}
