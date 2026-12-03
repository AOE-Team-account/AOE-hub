import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateSite, siteUrl, siteBotUserAgent } from "../../src/lib/site-private.ts";

const savedPrivate = process.env.SITE_PRIVATE;
const savedUrl = process.env.SITE_URL;
const savedPublicUrl = process.env.NEXT_PUBLIC_SITE_URL;

function restore() {
  if (savedPrivate === undefined) delete process.env.SITE_PRIVATE;
  else process.env.SITE_PRIVATE = savedPrivate;
  if (savedUrl === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = savedUrl;
  if (savedPublicUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = savedPublicUrl;
}

test("SITE_PRIVATE unset or unknown is private; only explicit false is public", () => {
  try {
    delete process.env.SITE_PRIVATE;
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "";
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "true";
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "1";
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "yes";
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "maybe";
    assert.equal(isPrivateSite(), true);
    process.env.SITE_PRIVATE = "false";
    assert.equal(isPrivateSite(), false);
    process.env.SITE_PRIVATE = "0";
    assert.equal(isPrivateSite(), false);
    process.env.SITE_PRIVATE = "no";
    assert.equal(isPrivateSite(), false);
    process.env.SITE_PRIVATE = "FALSE";
    assert.equal(isPrivateSite(), false);
  } finally {
    restore();
  }
});

test("siteUrl prefers SITE_URL, strips a trailing slash, and falls back", () => {
  try {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    process.env.SITE_URL = "https://aoe.name/";
    assert.equal(siteUrl(), "https://aoe.name");
    delete process.env.SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://aoe.ai/";
    assert.equal(siteUrl(), "https://aoe.ai");
    process.env.SITE_URL = "https://aoe.name";
    assert.equal(siteUrl(), "https://aoe.name");
    assert.equal(siteBotUserAgent(), "AOEhubBot/1.0 (+https://aoe.name)");
  } finally {
    restore();
  }
});
