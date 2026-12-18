// Text pasted from Word, Apple Pages and similar apps (Dec 17–18, 2026).
// Word gives sizes in pt; the hub keeps only px and em, so pt becomes px (x 4/3, kept between
// 10 and 48 px, the range the server allows). Office/Pages-only styles, comments and XML blocks
// are removed. Everything else is left to the editor's own rules and then to the server's allowlist.
export function tidyPastedHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<xml[\s\S]*?<\/xml>/gi, "")
    .replace(/<o:p>\s*<\/o:p>/gi, "")
    .replace(/<\/?o:p>/gi, "")
    .replace(/\sclass="[^"]*Mso[^"]*"/gi, "")
    .replace(/\sclass="Apple-interchange-newline"/gi, "")
    .replace(/font-size:\s*([\d.]+)pt/gi, (_m, pt: string) => {
      const px = Math.round(Math.min(48, Math.max(10, (parseFloat(pt) * 4) / 3)));
      return "font-size: " + px + "px";
    })
    .replace(/mso-[a-z-]+\s*:[^;"']*;?/gi, "");
}
