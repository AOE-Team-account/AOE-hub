// Builds the weekly email (plain text and HTML). Pure: no database, no network, no country. The
// caller gives it the already-chosen items, the two signed links and a t() for the member's language.
// key = "post:<id>" or "file:<id>" for pinned items (used to remember what a member already got); never shown or sent.
export interface DigestItem { title: string; excerpt: string; url: string; key?: string }
export interface DigestContent { pinned: DigestItem[]; news: DigestItem[] }
export interface DigestLinks { unsubscribe: string; parentOff: string }
// Shown in every email: DIGEST_SENDER_NAME, the contact address (CONTACT_EMAIL) and DIGEST_OFFICIAL_SITE. Passed in so this file has no imports.
export interface DigestSender { name: string; email: string; site: string }
type T = (key: string, params?: Record<string, string | number>) => string;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderDigest(t: T, content: DigestContent, links: DigestLinks, from: DigestSender): { subject: string; text: string; html: string } {
  const sender = t("digest.email.sentBy", { name: from.name, email: from.email, site: from.site });
  const section = (heading: string, items: DigestItem[]) => ({
    text: items.length ? [heading, ...items.map((i) => `- ${i.title}\n  ${i.excerpt ? i.excerpt + "\n  " : ""}${t("digest.email.read")}: ${i.url}`)].join("\n") : "",
    html: items.length
      ? `<h2 style="font-size:16px;margin:22px 0 8px">${esc(heading)}</h2>` + items.map((i) =>
          `<div style="margin:0 0 14px"><a href="${esc(i.url)}" style="font-weight:600;color:#1b5e8c;text-decoration:none">${esc(i.title)}</a>` +
          (i.excerpt ? `<div style="color:#444;font-size:14px;margin-top:2px">${esc(i.excerpt)}</div>` : "") + `</div>`).join("")
      : "",
  });
  const pinned = section(t("digest.email.pinnedHeading"), content.pinned);
  const news = section(t("digest.email.newsHeading"), content.news);
  const text = [
    t("digest.email.hello"), "", pinned.text, news.text, "",
    "--", t("digest.email.why"),
    `${t("digest.email.unsubscribe")}: ${links.unsubscribe}`,
    `${t("digest.email.parent")} ${links.parentOff}`,
    sender,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#222;max-width:600px;margin:0 auto;padding:16px">` +
    `<p style="font-size:18px;font-weight:700;margin:0 0 6px">${esc(from.name)}</p><p style="margin:0">${esc(t("digest.email.hello"))}</p>` +
    pinned.html + news.html +
    `<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px"><p style="font-size:12px;color:#666;margin:0 0 6px">${esc(t("digest.email.why"))}</p>` +
    `<p style="font-size:12px;margin:0 0 6px"><a href="${esc(links.unsubscribe)}" style="color:#1b5e8c">${esc(t("digest.email.unsubscribe"))}</a></p>` +
    `<p style="font-size:12px;color:#666;margin:0 0 6px">${esc(t("digest.email.parent"))} <a href="${esc(links.parentOff)}" style="color:#1b5e8c">${esc(t("digest.email.parentLink"))}</a></p>` +
    `<p style="font-size:12px;color:#666;margin:0">${esc(sender)}</p></body></html>`;
  return { subject: t("digest.email.subject"), text, html };
}

/** The first characters of a post as plain text (markdown marks and links removed). */
export function plainExcerpt(body: string, max = 200): string {
  const plain = body.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_`>~|]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > max ? plain.slice(0, max - 1).trimEnd() + "…" : plain;
}
