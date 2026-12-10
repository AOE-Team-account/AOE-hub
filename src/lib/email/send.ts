import "server-only";
import { CONTACT_EMAIL } from "@/lib/site";
import { buildBrevoPayload, type BrevoMessage, type SendOutcome } from "./brevo-payload";

// A short plain email to one outside person, sent through Brevo (BREVO_API_KEY).
// Used only for messages the law asks the hub to send (policy item 3: forwarding a
// counter-notice to the person who sent the copyright notice, and telling that
// person our decision). Never throws; returns false when it could not send, so
// the caller does not record the email as sent. The weekly best-posts email (src/lib/digest) also
// goes through here (sendEmailMessage, with HTML and unsubscribe headers) for members who opted in.
export const isEmailConfigured = () => Boolean(process.env.BREVO_API_KEY && CONTACT_EMAIL);

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  return sendEmailMessage(to, { subject, text });
}

// The same, for a message with an HTML part and/or extra headers (the weekly email), with a reason when it
// did not send. DG-5: a 400 from Brevo means this ONE message was refused (for example a bad or blocked
// address), so the weekly run skips that member. 401/402/403 (key, plan, sender) and 5xx, 429 and network
// trouble are "temporary": they affect every member, so the weekly run counts them as a failure of the run.
export async function sendEmailMessageDetailed(to: string, msg: BrevoMessage): Promise<SendOutcome> {
  const key = process.env.BREVO_API_KEY;
  if (!key || !CONTACT_EMAIL) return "temporary";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return "bad_recipient";
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(buildBrevoPayload(CONTACT_EMAIL, to, msg)),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return "sent";
    // Log the status only, never the address or the text (they hold personal data).
    console.error("Email was refused:", res.status);
    return res.status === 400 ? "bad_recipient" : "temporary";
  } catch (err) {
    console.error("Email failed:", err instanceof Error ? err.message : err);
    return "temporary";
  }
}

// The same, for a message with an HTML part and/or extra headers. True when it was sent.
export async function sendEmailMessage(to: string, msg: BrevoMessage): Promise<boolean> {
  return (await sendEmailMessageDetailed(to, msg)) === "sent";
}
