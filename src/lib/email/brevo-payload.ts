// What is sent to Brevo's transactional email address, built in one place so a test can check it.
// Only: sender, reply-to, one recipient, subject, text/html and (for the weekly email) the
// unsubscribe headers. No params, tags, attributes or contact data: nothing about a member's choices
// (such as the weekly email's country) is ever put here.
export interface BrevoMessage {
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
}

export function buildBrevoPayload(senderEmail: string, to: string, msg: BrevoMessage) {
  return {
    sender: { name: "AOEhub", email: senderEmail },
    replyTo: { email: senderEmail },
    to: [{ email: to }],
    subject: msg.subject,
    textContent: msg.text,
    ...(msg.html ? { htmlContent: msg.html } : {}),
    ...(msg.headers ? { headers: msg.headers } : {}),
  };
}

export type SendOutcome = "sent" | "bad_recipient" | "temporary";
