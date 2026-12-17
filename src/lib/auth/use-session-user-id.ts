"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/**
 * The signed-in person's id straight from the saved session (no profile lookup).
 * Used to decide "is this mine?" so the answer does not depend on the profile
 * row having loaded.
 */
export function useSessionUserId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const supabase = createClient();
    let alive = true;
    supabase.auth.getSession().then(({ data }) => { if (alive) setId(data.session?.user.id ?? null); });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => { if (alive) setId(session?.user.id ?? null); });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, []);
  return id;
}
