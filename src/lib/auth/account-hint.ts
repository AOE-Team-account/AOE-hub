// Account enumeration (tester finding F8/item 8, Dec 17, 2026).
// Forgot password and Resend confirmation show real failures (rate limit,
// network, service errors), as fixed in da77569. But if the auth service ever
// answers with an error that depends on whether the email has an account (for
// example "User not found", "Signups not allowed for otp", "already confirmed"),
// showing that error would tell a stranger which emails are registered. Those
// answers are treated like a success instead: the page shows its usual neutral
// "if that email..." message.
const HINTS = /not found|no user|user does not exist|signups? not allowed|otp_disabled|already (been )?confirmed|already (been )?registered|already exists|user_not_found|otp_disabled/i;

export function accountHint(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  return HINTS.test(err.message ?? "") || HINTS.test(err.code ?? "");
}
