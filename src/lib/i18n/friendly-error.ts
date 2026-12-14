import type { TParams, UiKey } from "./strings";

// Turns an error from the server or the database into a message in the reader's
// own language. The raw text is only ever LOOKED AT to pick a message: it is never
// shown (it may be English, or may carry internal detail). Anything not
// recognised becomes the generic "Something went wrong".

type T = (key: UiKey, params?: TParams) => string;

export interface FriendlyOptions {
  /** HTTP status of the answer, when there was one. */
  status?: number;
  /** Extra, more specific rules for one place: tried before the general ones. */
  extra?: readonly (readonly [RegExp, UiKey])[];
}

function textOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object" && "message" in raw && typeof (raw as { message: unknown }).message === "string") {
    return (raw as { message: string }).message;
  }
  return "";
}

export function friendlyErrorKey(raw: unknown, opts: FriendlyOptions = {}): UiKey {
  const text = textOf(raw);
  const status = opts.status ?? 0;
  for (const [pattern, key] of opts.extra ?? []) if (pattern.test(text)) return key;
  if (/on the hub.s block list/i.test(text)) return "error.blockedContent";
  if (status === 401 || /sign.?in required|not signed in|not authenticated|jwt/i.test(text)) return "error.signIn";
  if (status === 429 || /too many|rate limit|try again in a little while|slow down|please wait/i.test(text)) return "error.rateLimit";
  if (status >= 500) return "error.server";
  if (/network|failed to fetch|load failed|timed? ?out/i.test(text)) return "error.network";
  if (status === 403 || /not allowed|permission|forbidden|not authorized|only .{1,40} can|cannot be used/i.test(text)) return "error.notAllowed";
  if (status === 409 || /already|duplicate|unique/i.test(text)) return "error.already";
  if (status === 400 || status === 422 || /invalid|not valid|bad request|must be|characters|required|fill in|explain/i.test(text)) return "error.invalid";
  return "error.generic";
}

export function friendlyError(t: T, raw: unknown, opts: FriendlyOptions = {}): string {
  return t(friendlyErrorKey(raw, opts));
}

/** For a failed database write (post, comment, upload): a row-level-security refusal means the account can't post right now. */
export function friendlyWriteMessage(t: T, error: { code?: string; message?: string } | null | undefined, opts: FriendlyOptions = {}): string {
  if (error?.code === "42501") return t("error.accountCantPost");
  return friendlyError(t, error, { ...opts, extra: [[/row-level security|permission denied/i, "error.accountCantPost"], ...(opts.extra ?? [])] });
}
