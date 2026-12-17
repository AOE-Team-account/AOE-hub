import { test } from "node:test";
import assert from "node:assert/strict";

const root = new URL("../../", import.meta.url);
const { cleanHtml, htmlToText, prepareHtml, HTML_MAX } = await import(new URL("src/lib/html/sanitize.ts", root).href);
const { markdownToHtml } = await import(new URL("src/lib/html/markdown-to-html.ts", root).href);
const { tidyPastedHtml } = await import(new URL("src/lib/html/paste.ts", root).href);

test("sanitizer: scripts, event handlers and unknown tags are removed", () => {
  const out = cleanHtml('<p>Hi<script>alert(1)<\/script><img src=x onerror=alert(1)><iframe src="https://x.com"></iframe></p><style>p{}</style>');
  assert.equal(out, "<p>Hi</p>");
  assert.doesNotMatch(cleanHtml('<p onclick="x()" onmouseover="y()">t</p>'), /on[a-z]+=/i);
});

test("sanitizer: only https and mailto links, with our rel and target", () => {
  const out = cleanHtml('<p><a href="javascript:alert(1)">js</a> <a href="JaVaScRiPt:alert(1)">js2</a> <a href="http://a.com">http</a> <a href="data:text/html,x">data</a> <a href="//evil.com">pr</a> <a href="https://ok.com/x" onclick="x" rel="opener" target="_self">ok</a> <a href="mailto:a@b.c">mail</a></p>');
  assert.doesNotMatch(out, /javascript|http:|data:|evil|onclick|rel="opener"|_self/i);
  assert.match(out, /<a href="https:\/\/ok\.com\/x" rel="noopener noreferrer nofollow" target="_blank">ok<\/a>/);
  assert.match(out, /<a href="mailto:a@b\.c" rel="noopener noreferrer nofollow" target="_blank">mail<\/a>/);
  assert.match(out, /<span>js<\/span>/); // the words stay, the link goes
});

test("sanitizer: styles outside the allowlist are dropped, allowed ones kept", () => {
  const out = cleanHtml('<p style="text-align:center;position:fixed;top:0;color:#ff0000;font-size:200px;background-image:url(https://x.com/a.png)">c</p><span style="font-size:14px;color:red;background-color:rgb(1,2,3)">s</span><strong style="color:#000">b</strong><mark style="background-color:#ff0;color:inherit">m</mark><p style="text-align:justify">j</p><span style="font-size:1.3em">e</span><span style="font-size:9px">tiny</span>');
  assert.match(out, /<p style="text-align:center;color:#ff0000">c<\/p>/);
  assert.match(out, /<span style="font-size:14px;background-color:rgb\(1,2,3\)">s<\/span>/);
  assert.match(out, /<strong>b<\/strong>/); // no style on strong
  assert.match(out, /<mark style="background-color:#ff0">m<\/mark>/);
  assert.match(out, /<p>j<\/p>/);
  assert.match(out, /<span style="font-size:1.3em">e<\/span>/);
  assert.match(out, /<span>tiny<\/span>/);
  assert.doesNotMatch(out, /position|background-image|200px|justify|inherit|red/);
});

test("sanitizer: a Word paste keeps text, colour and allowed sizes, drops mso styles and Office tags", () => {
  const word = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>.MsoNormal{mso-style-parent:""}</style></head><body><p class="MsoNormal" style="mso-line-height-alt:12pt;margin:0cm"><b><span lang="EN-US" style="font-size:18px;font-family:Calibri;mso-fareast-font-family:\'Times New Roman\';color:#1F3864">Week one</span></b><o:p></o:p></p><p class="MsoListParagraph" style="text-indent:-18pt;mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·</span>Reading</p><!--[if gte mso 9]><xml><w:WordDocument></w:WordDocument></xml><![endif]--></body></html>';
  const out = cleanHtml(word);
  assert.match(out, /<strong><span style="font-size:18px;color:#1F3864">Week one<\/span><\/strong>/);
  assert.doesNotMatch(out, /mso|class=|lang=|font-family|o:p|xml|text-indent|Mso/i);
  assert.match(out, /Reading/);
});

test("sanitizer: size cap and non-strings", () => {
  assert.equal(cleanHtml(42), "");
  assert.equal(cleanHtml("<p>" + "a".repeat(HTML_MAX + 10) + "</p>"), "");
  assert.equal(prepareHtml("<p>   </p>", 100), null);
  assert.equal(prepareHtml("<p>" + "a".repeat(200) + "</p>", 100), null);
  assert.deepEqual(prepareHtml("<p>Hi</p>", 100), { html: "<p>Hi</p>", text: "Hi" });
});

test("HTML to plain text: paragraphs, lists, nested lists, quotes and link addresses", () => {
  const html = cleanHtml('<h2>Title</h2><p>Hi <strong>there</strong> &amp; &lt;you&gt;<br>next line</p><ul><li><p>one</p></li><li><p>two</p><ul><li><p>sub</p></li></ul></li></ul><ol><li><p>a</p></li><li><p>b</p></li></ol><blockquote><p>quoted</p></blockquote><p>See <a href="https://x.com/a">this</a>, <a href="https://y.com">https://y.com</a> and <a href="mailto:a@b.c">a@b.c</a></p>');
  assert.equal(htmlToText(html), "Title\n\nHi there & <you>\nnext line\n\n- one\n- two\n  - sub\n\n1. a\n2. b\n\nquoted\n\nSee this (https://x.com/a), https://y.com and a@b.c");
});

test("old marks become editor HTML that survives the sanitizer unchanged", () => {
  const md = "## My week\n**Bold** and *it* and __u__ and ~~s~~ [large]big[/large]\nline two <b>not html</b>\n\n- one\n- two\n\n1. first\n2. second\n\n> a quote\n\n[a link](https://example.com) https://example.org.";
  const html = markdownToHtml(md);
  assert.match(html, /^<h2>My week<\/h2>/);
  assert.match(html, /<strong>Bold<\/strong> and <em>it<\/em> and <u>u<\/u> and <s>s<\/s> <span style="font-size: 1.3em">big<\/span><br>line two &lt;b&gt;not html&lt;\/b&gt;/);
  assert.match(html, /<ul><li><p>one<\/p><\/li><li><p>two<\/p><\/li><\/ul><ol><li><p>first<\/p><\/li><li><p>second<\/p><\/li><\/ol><blockquote><p>a quote<\/p><\/blockquote>/);
  assert.match(html, /<a href="https:\/\/example\.com">a link<\/a> <a href="https:\/\/example\.org">https:\/\/example\.org<\/a>\./);
  const text = htmlToText(cleanHtml(html));
  assert.match(text, /^My week\n\nBold and it and u and s big\nline two <b>not html<\/b>\n\n- one\n- two\n\n1\. first\n2\. second\n\na quote\n\na link \(https:\/\/example\.com\) https:\/\/example\.org\.$/);
});

test("Word paste: pt sizes become allowed px sizes, colours stay, mso styles go", () => {
  const word = '<!--[if gte mso 9]><xml></xml><![endif]--><p class="MsoNormal"><span style="font-size:14.0pt;mso-bidi-font-size:11pt;color:#C00000;mso-themecolor:accent2">Big red</span> <span style="font-size:8pt">tiny</span> <span style="font-size:72pt">huge</span></p>';
  const out = cleanHtml(tidyPastedHtml(word));
  assert.equal(out, '<p><span style="font-size:19px;color:#C00000">Big red</span> <span style="font-size:11px">tiny</span> <span style="font-size:48px">huge</span></p>');
});
