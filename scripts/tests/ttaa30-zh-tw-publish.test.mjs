import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (l) => JSON.parse(fs.readFileSync(new URL("../../src/lib/i18n/" + l + ".json", import.meta.url), "utf8"));

test("Traditional Chinese uses 發布 for publishing and posting", () => {
  const tw = read("zh-TW");
  const en = read("en");
  assert.deepEqual(Object.keys(tw).filter((k) => tw[k].includes("釋出")), []);
  assert.equal(tw["board.createPost"], "發布貼文");
  const keys = [
    "board.postBuzzora", "signin.body", "banner.suspended", "banner.restricted",
    "discussion.post", "discussion.posting", "ai.postYes", "ai.posted",
    "upload.flagged", "upload.post", "xnew.post", "file.postedBy",
    "previews.failedSome", "creator.hub.annPosted", "creator.hub.annPost",
    "creator.hub.linksConfirm", "takedown.intro", "discussion.replyPost",
    "buzz.staffLabel", "buzz.new.open", "buzz.new.post", "buzz.new.posting",
    "buzz.new.error", "video.add.post", "video.add.done", "error.blockedContent",
  ];
  for (const k of keys) {
    assert.ok(tw[k].includes("發布"), k);
    assert.match(en[k], /post|publish/i, k);
  }
  assert.ok(tw["ai.posted"].includes("始終教育"));
  assert.ok(tw["xnew.post"].includes("始終教育"));
});
