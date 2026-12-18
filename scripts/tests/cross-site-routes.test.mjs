import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// Every browser-called write route under src/app/api must refuse requests from another site
// (refuseCrossSite) as the first thing in each write handler. Server-to-server routes are exempt:
// the scheduled jobs (/api/cron/*, called by GitHub Actions with CRON_SECRET) and the Supabase
// Auth hook (/api/auth-hooks/*, signed with its own secret).
const root = process.cwd();
const apiDir = path.join(root, "src/app/api");
const EXEMPT = [/^cron\//, /^auth-hooks\//];
const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function routeFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith("._")) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (/^route\.(ts|tsx|js)$/.test(name)) out.push(p);
  }
  return out;
}

// Splits a route file into its exported handlers: [{ method, body }].
function handlers(src) {
  const re = /export\s+(?:async\s+)?(?:function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|const\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*=)/g;
  const found = [];
  let m;
  while ((m = re.exec(src))) found.push({ method: m[1] || m[2], start: m.index });
  return found.map((h, i) => ({ method: h.method, body: src.slice(h.start, i + 1 < found.length ? found[i + 1].start : src.length) }));
}

test("every browser-called write route refuses cross-site requests first", () => {
  const missing = [];
  let checked = 0;
  for (const file of routeFiles(apiDir)) {
    const rel = path.relative(apiDir, path.dirname(file)).split(path.sep).join("/");
    if (EXEMPT.some((rx) => rx.test(rel + "/"))) continue;
    const src = readFileSync(file, "utf8");
    for (const h of handlers(src)) {
      if (!WRITE.has(h.method)) continue;
      checked++;
      const open = h.body.indexOf("{", h.body.indexOf(")"));
      const first = h.body.slice(open + 1).trimStart();
      const imported = /import\s*\{[^}]*\brefuseCrossSite\b[^}]*\}\s*from\s*"@\/lib\/origin-guard"/.test(src);
      if (!imported || !/^const cross = refuseCrossSite\(\w+\);\s*if \(cross\) return cross;/.test(first)) {
        missing.push(rel + " " + h.method);
      }
    }
  }
  assert.ok(checked >= 40, "expected to check the write handlers, found " + checked);
  assert.deepEqual(missing, [], "write handlers missing the cross-site check as their first step");
});

test("server-to-server routes keep their own secret check", () => {
  for (const file of routeFiles(path.join(apiDir, "cron"))) {
    assert.match(readFileSync(file, "utf8"), /isCronRequest\(request\)/, file);
  }
  assert.match(readFileSync(path.join(apiDir, "auth-hooks/before-user-created/route.ts"), "utf8"), /verifyStandardWebhook\(/);
});
