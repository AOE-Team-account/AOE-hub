// For node --test: loads app .ts files, drops "server-only" and swaps chosen modules for stubs.
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const srcRoot = new URL("../../src/", import.meta.url);
const data = (code) => "data:text/javascript," + encodeURIComponent(code);

/** stubs: { "lib/storage/r2.ts": "export function ..." } */
export function loadWithStubs(stubs = {}) {
  const byUrl = new Map(Object.entries(stubs).map(([p, code]) => [new URL(p, srcRoot).href, data(code)]));
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec === "server-only") return { url: data(""), shortCircuit: true };
      let url = spec.startsWith("@/") ? new URL(spec.slice(2), srcRoot).href : spec.startsWith(".") && ctx.parentURL?.startsWith("file:") ? new URL(spec, ctx.parentURL).href : null;
      if (!url || !url.startsWith(srcRoot.href)) return next(spec, ctx);
      if (!/\.[cm]?[jt]sx?$/.test(url)) for (const ext of [".ts", ".tsx"]) if (fs.existsSync(fileURLToPath(url + ext))) { url += ext; break; }
      return { url: byUrl.get(url) ?? url, shortCircuit: true };
    },
  });
}
