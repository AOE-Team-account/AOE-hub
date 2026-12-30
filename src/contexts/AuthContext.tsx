"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { supabaseUrl, supabaseAnonKey } from "@/lib/supabase/config";
import { signOutWithoutWaiting } from "@/lib/auth/sign-out-fast";
import { initialsFromName, userFromProfileRow, type ProfileRow } from "@/lib/profile";
import type { User } from "@/lib/types";
import { DEFAULT_RETURN_PATH } from "@/lib/safe-return-path";
import { checkOnboardingAfterSignIn, isOnboardingWaitPath } from "@/lib/auth/onboarding-after-sign-in";
import { safeReturnPath } from "@/lib/safe-return-path";
import { useTheme, type FontCode } from "@/contexts/ThemeContext";
import { FONT_CODES } from "@/lib/profile-look";

// Real Supabase auth (Phase 2). Session lives in cookies (via @supabase/ssr)
// so it's readable both client- and server-side; this context just mirrors
// that session into React state and looks up the matching `profiles` row.

interface AuthContextValue {
  status: "guest" | "authed";
  user: User | null;
  /** Initials for the header circle while the profile is still loading. */
  earlyInitials: string;
  /** False until the initial session check has completed. Gated pages MUST
   *  wait for this before deciding whether to redirect a visitor away —
   *  otherwise a page's own mount effect can redirect before the session
   *  has even been read, incorrectly bouncing an already-signed-in visitor
   *  on every hard refresh of a gated route. */
  hydrated: boolean;
  isSignInModalOpen: boolean;
  /** Returns true if already signed in; otherwise opens the sign-in modal
   *  and remembers where to return to, returning false so the caller can
   *  bail out of whatever gated action triggered this. */
  requireAuth: () => boolean;
  openSignInModal: () => void;
  closeSignInModal: () => void;
  signOut: () => Promise<void>;
  /** After the account was deleted: forget the session in this browser only (no logout call, which would get 403) and open the boards with a goodbye note. */
  signOutAfterAccountDeleted: () => void;
  /** Consumes and clears the page to return to after login/onboarding. */
  consumePendingReturn: () => string;
  /** Re-fetches the profiles row for the current user (e.g. after onboarding
   *  writes onboarding_experience/onboarding_reason, or points change). */
  refreshProfile: () => Promise<void>;
  /** Immediately merges local profile changes (e.g. avatar, ring, following count) into React state without waiting for a reload. */
  patchUser: (patch: Partial<User>) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const DEFAULT_RETURN = DEFAULT_RETURN_PATH;
export const AFTER_SIGN_IN_KEY = "aoehub.afterSignIn";
export const ACCOUNT_DELETED_KEY = "aoehub.accountDeleted";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<"guest" | "authed">("guest");
  const [user, setUser] = useState<User | null>(null);
  // Initials shown in the header circle while the profile is still loading, so it is not blank.
  const [earlyInitials, setEarlyInitials] = useState<string>("");
  const [hydrated, setHydrated] = useState(false);
  const [isSignInModalOpen, setSignInModalOpen] = useState(false);
  const [pendingReturn, setPendingReturn] = useState<string>(DEFAULT_RETURN);
  const pathname = usePathname();
  const supabase = useRef(createClient()).current;
  const { setFontChoice, resetTheme } = useTheme();

  // Right after signing in on /login, the login form leaves a note here. Once the
  // member's profile is loaded on a real page, a member who has not done the
  // first-time questions yet is sent to /onboarding once, whatever page they
  // ended up on. The note stays until that check has really run, so a redirect,
  // a profile that loads while still on /login, or a link clicked during
  // sign-in cannot make a new member skip the questions.
  const onboardingProfile = useRef<{ profile: ProfileRow; userId: string } | null>(null);
  function sendToOnboardingIfNew() {
    const loadedProfile = onboardingProfile.current;
    if (!loadedProfile) return;
    let marker: string | null = null;
    try {
      marker = window.sessionStorage.getItem(AFTER_SIGN_IN_KEY);
    } catch { return; }
    const { profile, userId } = loadedProfile;
    const decision = checkOnboardingAfterSignIn({
      marker,
      profileId: profile.id ?? null,
      userId,
      onboardedAt: (profile as ProfileRow & { onboarded_at?: string | null }).onboarded_at,
      pathname: window.location.pathname,
    });
    if (decision.action === "none") {
      // Even without the login-form marker (e.g. after clicking an email confirm link),
      // any signed-in member without onboarded_at must finish onboarding first.
      const onboardedAt = (profile as ProfileRow & { onboarded_at?: string | null }).onboarded_at;
      if (profile.id === userId && !onboardedAt && !isOnboardingWaitPath(window.location.pathname)) {
        const next = safeReturnPath(window.location.pathname);
        window.location.replace(`/onboarding?next=${encodeURIComponent(next)}`);
        return;
      }
    }
    if (decision.action === "none" || decision.action === "keep") return;
    try { window.sessionStorage.removeItem(AFTER_SIGN_IN_KEY); } catch { /* ignore */ }
    if (decision.action === "redirect") window.location.replace(decision.to);
  }

  // Check again whenever the page changes (for example after leaving /login, or
  // after a client-side link click), using the profile that is already loaded.
  useEffect(() => {
    sendToOnboardingIfNew();
  }, [pathname]);

  // Before the profile arrives, use the initials saved from the last visit, or the
  // name given at sign-up (kept in the session), so the header circle shows letters.
  function rememberEarlyInitials(sessionUser: { id: string; user_metadata?: Record<string, unknown> } | null | undefined) {
    if (!sessionUser) {
      setEarlyInitials("");
      return;
    }
    let cached = "";
    try {
      cached = window.localStorage.getItem("aoehub.initials." + sessionUser.id) || "";
    } catch { /* ignore */ }
    const metaName = typeof sessionUser.user_metadata?.name === "string" ? sessionUser.user_metadata.name : "";
    setEarlyInitials(cached || (metaName.trim() ? initialsFromName(metaName) : ""));
  }

  async function loadProfile(userId: string) {
    // Your own full profile (with the private fields) comes from my_profile(): the
    // profiles table only shows everyone's public columns (AOE-SEC-03).
    // These three reads don't depend on each other, so ask for them together
    // instead of one after another (signed-in pages wait for this on every load).
    const [{ data: rows, error }, { data: roleRows }, { data: restriction }] = await Promise.all([
      supabase.rpc("my_profile"),
      supabase.from("user_roles").select("role").eq("user_id", userId),
      // A one-week restriction in force (own rows only — see the restrictions policy).
      supabase
        .from("restrictions")
        .select("ends_at")
        .eq("user_id", userId)
        .is("lifted_at", null)
        .gt("ends_at", new Date().toISOString())
        .order("ends_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    const data = Array.isArray(rows) ? rows.find((r: { id?: string }) => r.id === userId) : null;
    if (error || !data) {
      setUser(null);
      return;
    }
    const loaded = userFromProfileRow(
      data as ProfileRow,
      (roleRows ?? []).map((r) => r.role as string),
      (restriction?.ends_at as string | undefined) ?? undefined
    );
    setUser(loaded);
    setEarlyInitials(loaded.initials);
    try {
      window.localStorage.setItem("aoehub.initials." + userId, loaded.initials);
    } catch { /* ignore */ }
    onboardingProfile.current = { profile: data as ProfileRow, userId };
    sendToOnboardingIfNew();
    // Apply the viewer's saved profile font if they haven't already picked a font in this browser.
    try {
      const stored = JSON.parse(window.localStorage.getItem("aoehub.theme") || "{}") as { fontChoice?: string };
      if (!stored.fontChoice && loaded.postFont && (FONT_CODES as readonly string[]).includes(loaded.postFont)) {
        setFontChoice(loaded.postFont as FontCode);
      }
    } catch { /* ignore */ }
  }

  useEffect(() => {
    let cancelled = false;

    supabase.auth
      .getSession()
      .then(async ({ data: { session } }) => {
        if (cancelled) return;
        if (session?.user) {
          setStatus("authed");
          rememberEarlyInitials(session.user);
          try {
            await loadProfile(session.user.id);
          } catch {
            // Keep authenticated status even if profile fetch hits a transient error.
          }
        }
      })
      .catch(() => {
        // Never leave hydrated stuck false on transient auth errors.
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });

    const { data: subscription } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (cancelled) return;
      // The first session is already read by getSession() above; don't load the profile twice.
      if (event === "INITIAL_SESSION") return;
      if (session?.user) {
        setStatus("authed");
        rememberEarlyInitials(session.user);
        // Don't hold up the sign-in itself: the sign-in call waits for this
        // listener to finish, so the profile loads in the background.
        void loadProfile(session.user.id).catch(() => {
          // ignore transient profile fetch error
        });
      } else {
        setStatus("guest");
        setUser(null);
        setEarlyInitials("");
        onboardingProfile.current = null;
        if (event === "SIGNED_OUT") resetTheme();
      }
      setHydrated(true);
    });

    return () => {
      cancelled = true;
      subscription.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function requireAuth() {
    if (status === "authed") return true;
    setPendingReturn(pathname || DEFAULT_RETURN);
    setSignInModalOpen(true);
    return false;
  }

  async function signOut() {
    resetTheme();
    // Forget the session in this browser now and end it on the sign-in service in
    // the background, so a slow answer there no longer holds up signing out.
    if (!signOutWithoutWaiting(supabaseUrl, supabaseAnonKey)) {
      await supabase.auth.signOut();
    }
    // "/" is the 3D garden, a plain page outside the app router: load it fresh.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/";
  }

  function signOutAfterAccountDeleted() {
    resetTheme();
    signOutWithoutWaiting(supabaseUrl, supabaseAnonKey, { notifyServer: false });
    try {
      window.sessionStorage.setItem(ACCOUNT_DELETED_KEY, "1");
    } catch { /* the note is only for the goodbye message */ }
    // "/" is the 3D garden, a plain page outside the app, so go to the boards where the note can show.
    // A full load, so every part of the page sees the signed-out state.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/experience");
  }

  function consumePendingReturn() {
    const target = pendingReturn || DEFAULT_RETURN;
    setPendingReturn(DEFAULT_RETURN);
    return target;
  }

  async function refreshProfile() {
    if (user) await loadProfile(user.id);
  }

  function patchUser(patch: Partial<User>) {
    setUser((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  const value = useMemo(
    () => ({
      status,
      user,
      earlyInitials,
      hydrated,
      isSignInModalOpen,
      requireAuth,
      openSignInModal: () => setSignInModalOpen(true),
      closeSignInModal: () => setSignInModalOpen(false),
      signOut,
      signOutAfterAccountDeleted,
      consumePendingReturn,
      refreshProfile,
      patchUser,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status, user, earlyInitials, hydrated, isSignInModalOpen, pathname, pendingReturn]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/** For pages that only make sense when signed in: redirects to `redirectTo`
 *  if the visitor turns out to be a guest, a page can pass `extraCheck`
 *  (e.g. `(user) => user.isCreator`) to also gate on that. Waits
 *  for `hydrated` first — see the note on AuthContextValue.hydrated. */
export function useRequireAuthPage(
  redirectTo: string,
  extraCheck?: (user: User) => boolean,
  options?: { openSignInModal?: boolean }
): boolean {
  const { hydrated, status, user, requireAuth } = useAuth();
  const router = useRouter();
  const allowed = hydrated && status === "authed" && (!extraCheck || (user !== null && extraCheck(user)));
  const openSignInModal = options?.openSignInModal !== false;

  useEffect(() => {
    if (!hydrated) return;
    const signedIn = openSignInModal ? requireAuth() : status === "authed";
    if (!signedIn || (extraCheck && user && !extraCheck(user))) {
      if (redirectTo === "/") window.location.replace("/"); // the 3D garden is a plain page
      else router.replace(redirectTo);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, status]);

  return allowed;
}
