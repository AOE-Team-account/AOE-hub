import type { UiKey } from "@/lib/i18n/strings";

type T = (key: UiKey, params?: Record<string, string | number>) => string;

export interface NotificationLike {
  body: string;
  kind?: string | null;
  data?: unknown;
}

const ROLE_NAME: Record<string, UiKey> = {
  watcher: "roleName.watcher",
  deacon: "roleName.deacon",
  answerer: "roleName.answerer",
  verified: "roleName.verified",
};

const GRANTED: Record<string, UiKey> = {
  watcher: "notif.roleGranted.watcher",
  deacon: "notif.roleGranted.deacon",
  answerer: "notif.roleGranted.answerer",
  verified: "notif.roleGranted.verified",
};

// Notifications whose English text the database writes word for word: shown from the site's own
// translations instead (free, instant, never waits for the AI).
const FIXED: Record<string, UiKey> = {
  "Someone answered your question.": "notif.questionAnswered",
  "Someone replied to your comment.": "notif.commentReply",
  "An urgent report needs attention. Open the Creator panel to see it.": "notif.urgentReport",
  "Your restriction was lifted.": "notif.restrictionLifted",
  "Your suspension was lifted. You can use your account again.": "notif.accountRestored",
  "The notice sender reported a court action, so your item stays hidden for now.": "notif.counterSuit",
  "Your copyright appeal has a decision.": "notif.copyrightAppealDecided",
  "Your counter-notice was sent on. The timer to put your item back is running.": "notif.counterForwarded",
  "Your item is back after your counter-notice.": "notif.counterRestored",
};

function roleOf(data: unknown): string | null {
  if (data && typeof data === "object" && "role" in data) {
    const r = (data as { role: unknown }).role;
    return typeof r === "string" ? r : null;
  }
  return null;
}

/**
 * The text of a notification in the reader's language when it is one the site knows (role messages,
 * invitations, two-step reminders, question alerts, fixed messages). Null for anything else: the caller then
 * shows the stored text through the AI translation (Translated).
 * Before Dec 17, 2026 these were shown as the stored English text (the on-screen role message was never
 * translated at all).
 */
export function notificationText(t: T, n: NotificationLike): string | null {
  const role = roleOf(n.data);
  const roleName = role && ROLE_NAME[role] ? t(ROLE_NAME[role]) : role ?? "";
  switch (n.kind) {
    case "role-granted":
      return role && GRANTED[role] ? t(GRANTED[role]) : role ? t("notif.roleGranted.other", { role: roleName }) : null;
    case "role-revoked":
      return role ? t("notif.roleRevoked", { role: roleName }) : null;
    case "role-invite":
      return role ? t("notif.roleInvite", { role: roleName }) : null;
    case "content-removed":
      return t("notice.contentRemoved") + " " + t("notice.appealRoute");
    case "account-closed-spam":
      return t("notice.accountClosedSpam") + " " + t("notice.appealRoute");
    case "copyright-removed":
      return t("notice.copyrightRemoved");
    case "two-step-request":
      return t("notif.twoStepRequest");
    case "question-asked": {
      const m = /^A question needs an answer: "([\s\S]*)"$/.exec(n.body);
      return m ? t("notif.questionAsked", { title: m[1] }) : null;
    }
  }
  // Older removal notices (before Dec 17, 2026) named the reason; show the neutral wording instead.
  if (/^Your (file|post|comment) was removed because it broke our rules: /.test(n.body)) return t("notice.contentRemoved") + " " + t("notice.appealRoute");
  const fixed = FIXED[n.body.trim()];
  return fixed ? t(fixed) : null;
}
