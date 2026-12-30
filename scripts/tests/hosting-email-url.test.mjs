import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks, createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadWithStubs } from "./server-stub-loader.mjs";

const require = createRequire(import.meta.url);
const id = "11111111-2222-4333-8444-555555555555";
globalThis.state = { emails: [], reads: 0 };

loadWithStubs({
  "lib/email/send.ts": "export const isEmailConfigured=()=>true; export async function sendEmail(to,subject,text){globalThis.state.emails.push({to,subject,text});return true;}",
  "lib/origin-guard.ts": "export const refuseCrossSite=()=>null;",
  "lib/moderation/warning-counts.ts": "export const redEquivalentCount=(rows)=>rows.length;",
  "lib/supabase/server.ts": "export async function createClient(){return {auth:{getUser:async()=>({data:{user:{id:'staff'}}})},rpc:async()=>({error:null})};}",
  "lib/supabase/service.ts": `
    export function createServiceRoleClient(){
      return {
        rpc: async()=>({data:[{email:'staff@example.invalid',top_role:'creator'}]}),
        auth:{admin:{getUserById:async()=>({data:{user:{email:'member@example.invalid'}}})}},
        from(table){
          const s=globalThis.state;
          let data;
          if(table==='experience_posts') data={author_id:'author'};
          else if(table==='moderation_reasons') data={level:'Red',label:'Test warning'};
          else if(table==='warnings') data=s.reads++===0?[]:Array.from({length:5},()=>({level:'Red'}));
          const q={select(){return q;},eq(){return q;},is(){return q;},
            maybeSingle:async()=>({data,error:null}),single:async()=>({data,error:null}),
            then(resolve,reject){return Promise.resolve({data,error:null}).then(resolve,reject);}};
          return q;
        }
      };
    }`,
});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "next/server") return { url: pathToFileURL(require.resolve("next/server.js")).href, shortCircuit: true };
    return next(spec, ctx);
  },
});

const load = (p) => import(new URL("../../" + p, import.meta.url).href);
const { POST } = await load("src/app/api/moderation/warn/route.ts");
const { notifyUrgentByEmail } = await load("src/lib/moderation/urgent-report-email.ts");

beforeEach(() => {
  globalThis.state.emails = [];
  globalThis.state.reads = 0;
  delete process.env.SITE_URL;
  delete process.env.NEXT_PUBLIC_SITE_URL;
});

async function sendBoth() {
  const res = await POST(new Request("http://localhost/api/moderation/warn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "post", id, reason: "test" }),
  }));
  assert.equal(res.status, 200);
  await notifyUrgentByEmail(id, "post", "test reason", "test details");
  return globalThis.state.emails.map((e) => e.text);
}

for (const site of ["https://aoe.ai", "https://aoe.name"]) {
  test("moderation emails use SITE_URL " + site, async (t) => {
    process.env.SITE_URL = site + "/";
    process.env.NEXT_PUBLIC_SITE_URL = "https://build.example.invalid";
    const log = t.mock.method(console, "error", () => {});
    const emails = await sendBoth();
    assert.equal(emails.length, 3);
    assert.ok(emails[0].includes(site + "/appeal"));
    assert.ok(emails[1].includes(site + "/creator"));
    assert.ok(emails[2].includes(site + "/creator?report=" + id));
    assert.equal(log.mock.callCount(), 0);
  });
}

for (const missing of [undefined, "", "   "]) {
  test("missing SITE_URL logs an error and sends emails without links: " + JSON.stringify(missing), async (t) => {
    if (missing !== undefined) process.env.SITE_URL = missing;
    const errors = [];
    t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
    const emails = await sendBoth();
    assert.equal(emails.length, 3, "urgent and warning notifications should still be delivered");
    for (const email of emails) {
      assert.doesNotMatch(email, /aoe\.name|aoe\.ai|https?:\/\//);
      assert.match(email, /sign in to AOEhub/i);
    }
    assert.equal(errors.length, 2);
    assert.ok(errors.every((e) => e.includes("SITE_URL is missing or empty")));
  });
}

test("moderation email code contains no hardcoded aoe.name fallback", () => {
  for (const p of ["src/app/api/moderation/warn/route.ts", "src/lib/moderation/urgent-report-email.ts", "src/lib/site-private.ts"]) {
    const source = fs.readFileSync(new URL("../../" + p, import.meta.url), "utf8");
    const code = source.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.doesNotMatch(code, /https?:\/\/(?:www\.)?aoe\.name/, p);
  }
});
