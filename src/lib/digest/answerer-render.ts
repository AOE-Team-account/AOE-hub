// Builds the Answerers' daily "new questions" email (plain text and HTML). Pure: no database, no network.
// The caller gives it the new questions, the signed stop link and a t() for the Answerer's language.
export interface QuestionItem { title: string; excerpt: string; url: string }
export interface AnswererSender { name: string; email: string; site: string }
type T = (key: string, params?: Record<string, string | number>) => string;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderAnswererDigest(t: T, items: QuestionItem[], stopLink: string, from: AnswererSender): { subject: string; text: string; html: string } {
  const sender = t("digest.email.sentBy", { name: from.name, email: from.email, site: from.site });
  const n = items.length;
  const text = [
    t("answererDigest.hello", { n }), "",
    ...items.map((i) => "- " + i.title + "\n  " + (i.excerpt ? i.excerpt + "\n  " : "") + t("answererDigest.answer") + ": " + i.url),
    "", "--", t("answererDigest.why"),
    t("answererDigest.stop") + ": " + stopLink,
    sender,
  ].join("\n");
  const html = '<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#222;max-width:600px;margin:0 auto;padding:16px">' +
    '<p style="font-size:18px;font-weight:700;margin:0 0 6px">' + esc(from.name) + '</p><p style="margin:0 0 16px">' + esc(t("answererDigest.hello", { n })) + "</p>" +
    items.map((i) => '<div style="margin:0 0 14px"><a href="' + esc(i.url) + '" style="font-weight:600;color:#1b5e8c;text-decoration:none">' + esc(i.title) + "</a>" +
      (i.excerpt ? '<div style="color:#444;font-size:14px;margin-top:2px">' + esc(i.excerpt) + "</div>" : "") + "</div>").join("") +
    '<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px"><p style="font-size:12px;color:#666;margin:0 0 6px">' + esc(t("answererDigest.why")) + "</p>" +
    '<p style="font-size:12px;margin:0 0 6px"><a href="' + esc(stopLink) + '" style="color:#1b5e8c">' + esc(t("answererDigest.stop")) + "</a></p>" +
    '<p style="font-size:12px;color:#666;margin:0">' + esc(sender) + "</p></body></html>";
  return { subject: t("answererDigest.subject", { n }), text, html };
}
