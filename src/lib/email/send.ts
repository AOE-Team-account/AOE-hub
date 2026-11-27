import "server-only";
import { CONTACT_EMAIL } from "@/lib/site";

// A short plain email to one outside person, sent through Brevo (BREVO_API_KEY).
// Used only for messages the law asks the hub to send (policy item 3: forwarding a
// counter-notice to the person who sent the copyright notice, and telling that
// person our decision). Never throws; returns false when it could not send, so
// the caller does not record the email as sent.
export const isEmailConfigured = () => Boolean(process.env.BREVO_API_KEY && CONTACT_EMAIL);

export async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  const key = process.env.BREVO_API_KEY;
  if (!key || !CONTACT_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return false;
  try {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { name: "AOEhub", email: CONTACT_EMAIL },
        replyTo: { email: CONTACT_EMAIL },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      // Log the status only, never the address or the text (they hold personal data).
      console.error("Email was refused:", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("Email failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
