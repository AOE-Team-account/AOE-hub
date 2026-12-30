import { safeReturnPath } from "@/lib/safe-return-path";

// Right after signing in on /login, the login form leaves a note in
// sessionStorage (AFTER_SIGN_IN_KEY). Once the member's profile is loaded on a
// real page, a member who has not done the first-time questions yet
// (no onboarded_at) is sent to /onboarding once, whatever page they ended up on.
// The note is only removed after that check has really run.

/** Pages where the first-time check waits instead of redirecting. */
const WAIT_PATHS = ["/login", "/signup", "/onboarding", "/policy", "/policies-update", "/auth", "/reset-password", "/forgot-password"];

export function isOnboardingWaitPath(pathname: string): boolean {
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return WAIT_PATHS.some((w) => p === w || p.startsWith(w + "/"));
}

export type OnboardingCheck =
  | { action: "none" } // no sign-in note: nothing to do
  | { action: "keep" } // not ready to decide yet: keep the note for later
  | { action: "clear" } // checked: the member already did the questions
  | { action: "redirect"; to: string }; // checked: send the member to the first-time questions

export function checkOnboardingAfterSignIn(input: {
  /** The sign-in note, or null when there is none. */
  marker: string | null;
  /** The loaded profile's id, or null when no profile is loaded. */
  profileId: string | null;
  userId: string;
  onboardedAt: string | null | undefined;
  pathname: string;
}): OnboardingCheck {
  if (input.marker === null) return { action: "none" };
  if (!input.profileId || input.profileId !== input.userId) return { action: "keep" };
  if (input.onboardedAt) return { action: "clear" };
  if (isOnboardingWaitPath(input.pathname)) return { action: "keep" };
  // The page the member is on now is where they carry on after the questions.
  const next = safeReturnPath(input.pathname);
  return { action: "redirect", to: `/onboarding?next=${encodeURIComponent(next)}` };
}
