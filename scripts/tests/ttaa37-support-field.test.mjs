import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

test("support custom amount has an id, a name, and an associated label", () => {
  const file = new URL("../../src/app/support/SupportPageClient.tsx", import.meta.url);
  const source = ts.createSourceFile("SupportPageClient.tsx", fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const inputs = [];
  const labels = [];
  function attrs(node) {
    const out = {};
    for (const p of node.attributes.properties) {
      if (!ts.isJsxAttribute(p)) continue;
      const init = p.initializer;
      out[p.name.getText(source)] = !init ? true : ts.isStringLiteral(init) ? init.text : init.getText(source);
    }
    return out;
  }
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(source);
      if (["input", "select", "textarea"].includes(tag)) inputs.push(attrs(node));
      if (tag === "label") labels.push({ ...attrs(node), text: node.parent.getText(source) });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(inputs.length > 0);
  for (const input of inputs) {
    assert.ok(input.id, "field needs an id");
    assert.ok(input.name, "field needs a name");
    const label = labels.find((l) => l.htmlFor === input.id);
    assert.ok(label, "field needs an associated label");
    assert.match(label.text, /tile\.name/);
  }
});
