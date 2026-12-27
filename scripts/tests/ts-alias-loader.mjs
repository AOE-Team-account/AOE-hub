// Lets node --test import app .ts files that use the "@/" alias or extensionless relative imports.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const srcRoot = new URL("../../src/", import.meta.url);
export async function resolve(specifier, context, next) {
  let spec = specifier;
  if (spec.startsWith("@/")) spec = new URL(spec.slice(2), srcRoot).href;
  if ((spec.startsWith(".") || spec.startsWith("file:")) && !/\.[cm]?[jt]sx?$/.test(spec)) {
    const base = spec.startsWith("file:") ? spec : new URL(spec, context.parentURL).href;
    for (const ext of [".ts", ".tsx"]) if (existsSync(fileURLToPath(base + ext))) return next(base + ext, context);
  }
  return next(spec, context);
}
