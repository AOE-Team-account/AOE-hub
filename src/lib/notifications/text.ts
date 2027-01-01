import type { UiKey } from "@/lib/i18n/strings";
import { reasonText } from "@/lib/i18n/reasons";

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
  "Your suspension was lifted. You can use your account again. Past warnings stay on your record.": "notif.accountRestored",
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
    case "new-comment": {
      const d = n.data && typeof n.data === "object" ? (n.data as Record<string, unknown>) : {};
      const name = typeof d.commenter_name === "string" && d.commenter_name.trim() ? d.commenter_name.trim() : t("verified.aMember");
      const title = typeof d.title === "string" ? d.title.trim() : "";
      const targetKind = typeof d.target_kind === "string" ? d.target_kind : "post";
      if (targetKind === "file") {
        return title ? t("notif.newCommentFileTitle", { name, title }) : t("notif.newCommentFile", { name });
      }
      if (targetKind === "buzzora") {
        return title ? t("notif.newCommentBuzzoraTitle", { name, title }) : t("notif.newCommentBuzzora", { name });
      }
      return title ? t("notif.newCommentPostTitle", { name, title }) : t("notif.newCommentPost", { name });
    }
    case "report-filed": {
      const d = n.data && typeof n.data === "object" ? (n.data as Record<string, unknown>) : {};
      const kindCode = typeof d.item_kind === "string" ? d.item_kind : "";
      const kindMap: Record<string, UiKey> = {
        file: "staff.kind.file",
        post: "staff.kind.post",
        comment: "staff.kind.comment",
        user: "staff.kind.user",
        picture: "staff.kind.picture",
      };
      const kindLabel = kindMap[kindCode] ? t(kindMap[kindCode]) : kindCode || t("staff.kind.post");
      const reasonCode = typeof d.reason === "string" ? d.reason : "";
      const reasonLabel = reasonCode ? reasonText(t, reasonCode) : "";
      const urgent = d.urgent === true;
      return t(urgent ? "notif.reportFiledUrgent" : "notif.reportFiled", { kind: kindLabel, reason: reasonLabel });
    }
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
  // Other notices the database or the server writes in English (Dec 17, 2026): shown from the site's own
  // translations, so they never depend on the AI translation being available.
  const b = n.body.trim();
  let m: RegExpExecArray | null;
  switch (n.kind) {
    case "account-restored":
      if (b === "Your account was restored.") return t("notif.accountRestoredOnly");
      break;
    case "warning": {
      m = /^You received a (.+?) warning: ([\s\S]+)\. Your record: ([\s\S]+)\. Repeated warnings lead to restrictions\. ?(Your account is restricted for one week: you can read and download, but not post, upload or comment\.)?$/.exec(b);
      if (m) return t("notif.warning", { level: m[1], reason: m[2], record: m[3] }) + (m[4] ? " " + t("notif.restrictedWeek") : "");
      break;
    }
    case "warning-withdrawn":
      m = /^A warning was withdrawn\. Your record is now: ([\s\S]+)\.$/.exec(b);
      if (m) return t("notif.warningWithdrawn", { record: m[1] });
      break;
    case "account-suspended":
      m = /^Your account was suspended while the hub's Creator reviews it\. Reason: ([\s\S]+)\.$/.exec(b);
      if (m) return t("notif.accountSuspended", { reason: m[1] });
      break;
    case "restriction":
      if (b === "Your account is restricted for one week: you can read and download, but not post, upload or comment.") return t("notif.restrictedWeek");
      break;
    case "security-alert":
      if (b.startsWith("A recovery key was just used to open the Creator panel.")) return t("notif.recoveryKeyUsed");
      break;
    case "profile-picture-removed":
      if (b.startsWith("Please change your profile picture.")) return t("notif.profilePictureRemoved");
      break;
    case "link-host-request":
      m = /^Your request was approved: links to (\S+) are now allowed\.$/.exec(b);
      if (m) return t("notif.linkHostApproved", { host: m[1] });
      m = /^Your request for links to (\S+) was not approved this time\.$/.exec(b);
      if (m) return t("notif.linkHostDeclined", { host: m[1] });
      break;
    case "appeal-decided":
      if (b.startsWith("Your appeal was accepted.")) return t("notif.appealAccepted") + b.slice("Your appeal was accepted.".length);
      if (b.startsWith("Your appeal was reviewed and the decision stands.")) return t("notif.appealStands") + b.slice("Your appeal was reviewed and the decision stands.".length);
      break;
    case "counter-notice-rejected":
      if (b === "Your counter-notice could not be accepted. Check the reason and try again.") return t("notif.counterRejected");
      break;
    case "counter-notice-closed":
      if (b === "Your counter-notice case is closed.") return t("notif.counterClosed");
      break;
    case "scan-flagged":
      m = /^A virus or something harmful was caught by our scanner in "([\s\S]*)"\. Please fix the file and upload it again, or contact us at (\S+)\.$/.exec(b);
      if (m) return t("notif.scanFlagged", { name: m[1], contact: m[2] });
      m = /^A file you shared, "([\s\S]*)", was checked again with newer virus information and a virus or something harmful was caught\. It has been removed\. Please contact us at (\S+) if you have questions\.$/.exec(b);
      if (m) return t("notif.rescanFlagged", { name: m[1], contact: m[2] });
      m = /^A stored file \("([\s\S]*)"\) was caught by the weekly virus re-check \(([\s\S]*)\) and removed\.$/.exec(b);
      if (m) return t("notif.rescanStored", { name: m[1], signature: m[2] });
      break;
    case "scan-failed":
      m = /^Sorry! "([\s\S]*)" looks like a packed-up archive inside/.exec(b);
      if (m) return t("notif.scanArchive", { name: m[1] });
      m = /^Your file "([\s\S]*)" failed to upload\. Please upload it again now or after a few minutes\. If you have any questions or problems, contact us at (\S+)\.$/.exec(b);
      if (m) return t("notif.scanFailed", { name: m[1], contact: m[2] });
      break;
    case "link-check":
      m = /^Good news! Your link to (.+) passed its safety check and is up now\.$/.exec(b);
      if (m) return t("notif.linkPassed", { host: m[1] });
      m = /^Sorry! We tucked away your link to (.+) because it did not pass a safety check\.$/.exec(b);
      if (m) return t("notif.linkHidden", { host: m[1] });
      break;
    case "member-sites-digest":
      m = /^New member websites today \((\d+)\): ([\s\S]*)$/.exec(b);
      if (m) return t("notif.newSites", { n: m[1], list: m[2] });
      break;
    case "storage-warning":
      m = /^Storage warning: Little heads up: the file storage \(Backblaze B2\) holds ([\d.]+) GB/.exec(b);
      if (m) return t("notif.b2Near", { gb: m[1] });
      m = /^Storage warning: Heads up, friend: the file storage \(Backblaze B2\) is full at ([\d.]+) GB/.exec(b);
      if (m) return t("notif.b2Full", { gb: m[1] });
      m = /^Storage warning: The hub's main storage \(Cloudflare R2\) now holds ([\d.]+) GB\./.exec(b);
      if (m) return t(b.includes("is used up") ? "notif.storageFull" : "notif.storageNear", { gb: m[1] });
      break;
    case "takedown-notice":
      if (b.startsWith("A takedown notice arrived from a sender whose notices are suspended.")) return t("notif.takedownSuspendedSender");
      if (b === "A formal copyright takedown notice arrived. Open the Creator panel to see it.") return t("notif.takedownCreator");
      if (b === "A formal copyright takedown notice arrived. Open the Watcher panel to see it under Copyright notices.") return t("notif.takedownWatcher");
      break;
  }
  // Older removal notices (before Dec 17, 2026) named the reason; show the neutral wording instead.
  if (/^Your (file|post|comment) was removed because it broke our rules: /.test(n.body)) return t("notice.contentRemoved") + " " + t("notice.appealRoute");
  const fixed = FIXED[n.body.trim()];
  return fixed ? t(fixed) : null;
}
