// Text pasted from Word and similar apps (Dec 17, 2026). Word gives sizes in pt; the hub keeps
// only px and em, so pt becomes px (x 4/3, kept between 10 and 48 px, the range the server allows).
// Office-only "mso-" styles and Office comments are removed. Everything else is left to the
// editor's own rules and then to the server's allowlist.
export function tidyPastedHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/font-size:\s*([\d.]+)pt/gi, (_m, pt: string) => {
      const px = Math.round(Math.min(48, Math.max(10, (parseFloat(pt) * 4) / 3)));
      return "font-size: " + px + "px";
    })
    .replace(/mso-[a-z-]+\s*:[^;"']*;?/gi, "");
}
