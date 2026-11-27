import "server-only";
import { CONTACT_EMAIL } from "@/lib/site";

// Email texts for policy item 3. [DRAFT]: final wording waits for Leo / the lawyer.
// English only for now (the notice sender's language is not known).

const fmt = (iso: unknown) => (typeof iso === "string" && iso ? `${iso.slice(0, 10)} (US Eastern business days)` : "-");

export function counterNoticeEmail(c: Record<string, unknown>): { subject: string; text: string } {
  const s = (k: string) => (typeof c[k] === "string" ? (c[k] as string) : "");
  return {
    subject: "[DRAFT] Counter-notice about your copyright notice (AOEhub)",
    text: [
      "[DRAFT] We received a counter-notice about material you asked us to remove.",
      `Your notice concerned: ${s("infringing_url")}`,
      "",
      "Counter-notice (as sent to us, 17 U.S.C. 512(g)(3)):",
      `Name: ${s("full_name")}`,
      `Address: ${s("postal_address")}`,
      `Phone: ${s("phone")}`,
      `Email: ${s("email")}`,
      `Material: ${s("material_description")}`,
      s("explanation") ? `Explanation: ${s("explanation")}` : "",
      "Statement under penalty of perjury of good-faith belief of mistake or misidentification: yes",
      "Consent to jurisdiction and to accept service of process: yes",
      `Signature: ${s("signature")}`,
      "",
      `Unless you tell us that you have filed a court action to stop the member, we will put the material back between ${fmt(c.restore_earliest_at)} and ${fmt(c.restore_latest_at)}.`,
      `To tell us about a court action, reply to ${CONTACT_EMAIL ?? "this email"}.`,
      "This copy is sent to you only because the law requires it. Please use these details only for this matter.",
    ].filter((l) => l !== "").join("\n"),
  };
}

export function noticeDecisionEmail(decision: string, url: string, appealLink: string, appealEnds: string): { subject: string; text: string } {
  const what = decision === "removed"
    ? "We removed the material your notice identified."
    : "We decided not to remove the material your notice identified.";
  return {
    subject: "[DRAFT] Decision on your copyright notice (AOEhub)",
    text: [
      "[DRAFT] " + what,
      `Your notice concerned: ${url}`,
      "",
      `If you disagree, you can appeal until ${appealEnds.slice(0, 10)} using this private link:`,
      appealLink,
      "",
      `Questions: ${CONTACT_EMAIL ?? ""}`,
    ].join("\n"),
  };
}

// Policy item 4: telling a sender their notice was clearly baseless. [DRAFT]
export function baselessNoticeEmail(action: string, url: string, suspendedUntil: string | null): { subject: string; text: string } {
  const lines = action === "suspension"
    ? [
        "[DRAFT] We found that another notice you sent us was clearly baseless.",
        `Because you were warned before, we will not handle notices from you until ${(suspendedUntil ?? "").slice(0, 10)}.`,
        "Urgent safety reports are still handled.",
      ]
    : [
        "[DRAFT] We found that a notice you sent us was clearly baseless, so we did not act on it.",
        "This is a warning. If you send clearly baseless notices again, we will stop handling your notices for a period.",
      ];
  return {
    subject: "[DRAFT] About your copyright notice (AOEhub)",
    text: [...lines, "", `Your notice concerned: ${url}`, "", `Questions: ${CONTACT_EMAIL ?? ""}`].join("\n"),
  };
}

// Policy item 9: Canadian notice and notice (Copyright Act s.41.26). [DRAFT]
// The notice goes to the member as sent to us; no fee; nothing is removed by this.
export function canadianNoticeForwardEmail(n: Record<string, unknown>): { subject: string; text: string } {
  const s = (k: string) => (typeof n[k] === "string" ? (n[k] as string) : "");
  return {
    subject: "[DRAFT] Notice of claimed copyright infringement (Canada) - AOEhub",
    text: [
      "[DRAFT] We received a notice under Canada's Copyright Act (\"notice and notice\") about something you shared on AOEhub.",
      "The law requires us to send it to you. We have not removed anything because of it, and we have not given the sender your name or email.",
      "",
      "The notice, as sent to us:",
      `Received: ${s("received_at").slice(0, 10)}`,
      `Sender: ${s("claimant_name")}`,
      `Sender's email: ${s("claimant_email")}`,
      s("claimant_address") ? `Sender's address: ${s("claimant_address")}` : "",
      s("rights_holder") ? `Copyright owner: ${s("rights_holder")}` : "",
      `Work claimed: ${s("original_work")}`,
      `Where on AOEhub: ${s("infringing_url")}`,
      `Signature: ${s("signature")}`,
      "",
      "You do not have to reply to us or to the sender. Do not pay anyone who asks for money because of this notice without getting advice.",
      `Questions: ${CONTACT_EMAIL ?? ""}`,
    ].filter((l) => l !== "").join("\n"),
  };
}

export function canadianSenderToldEmail(url: string, forwarded: boolean, reason: string | null): { subject: string; text: string } {
  return {
    subject: "[DRAFT] Your notice under Canada's Copyright Act (AOEhub)",
    text: [
      forwarded
        ? "[DRAFT] We forwarded your notice electronically to the person who posted the material."
        : `[DRAFT] We could not forward your notice to the person who posted the material. Reason: ${reason ?? "-"}`,
      `Your notice concerned: ${url}`,
      "We keep the records that identify that person for 12 months from the day we received your notice, as the law requires when you tell us within 6 months that you have started a court action about it.",
      `To tell us about a court action, reply to ${CONTACT_EMAIL ?? "this email"}. We charge no fee.`,
    ].join("\n"),
  };
}
