import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

// Board pages used to look up each author on their own (two database queries per
// author: the profile, then the badges). They now use one batched lookup.
for (const page of ["src/app/experience/page.tsx", "src/app/files/page.tsx"]) {
  test(`${page} loads authors in one batched lookup`, () => {
    const src = read(page);
    assert.match(src, /getUsersByIds\(/, "uses the batched author lookup");
    assert.doesNotMatch(src, /getUserById\(/, "does not look up authors one at a time");
    assert.match(src, /Promise\.all\(\[list(ExperiencePostsPage\([^)]*\)|ExperiencePosts\(\)|FilePosts\(\)), getServerT\(\)\]\)/, "list and language load together");
  });
}

test("getUsersByIds asks for all profiles once and all badges once", () => {
  const src = read("src/lib/data/users.ts");
  const fn = src.slice(src.indexOf("export async function getUsersByIds"));
  const body = fn.slice(0, fn.indexOf("\nexport ", 1) === -1 ? undefined : fn.indexOf("\nexport ", 1));
  assert.match(body, /\.in\("id", unique\)/);
  assert.match(body, /getBadgeMap\(supabase, unique\)/);
  assert.equal((body.match(/\.from\("profiles"\)/g) ?? []).length, 1);
  assert.match(body, /users\[row\.id\] = userFromProfileRow\(row, \[\], undefined, badges\[row\.id\] \?\? \[\]\)/, "same mapping as getUserById");
});

for (const page of ["src/app/experience/[postId]/page.tsx", "src/app/files/[fileId]/page.tsx"]) {
  test(`${page} loads comment authors and their badges together`, () => {
    const src = read(page);
    assert.match(src, /const \[\{ data: authorRows \}, badgeMap\] = await Promise\.all\(/);
  });
}
