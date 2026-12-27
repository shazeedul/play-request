import { test } from "node:test";
import assert from "node:assert/strict";
import { colour, format, kindOf, MAX_COLOURED, previewDoc, prettyXml, type Kind } from "./body.ts";

const join = (spans: { text: string }[]) => spans.map((s) => s.text).join("");
const classes = (text: string, kind: Kind) => colour(text, kind).filter((s) => s.cls).map((s) => `${s.cls}:${s.text}`);

test("the Content-Type says what a body is, and the first characters do when it doesn't", () => {
  assert.equal(kindOf([["Content-Type", "application/vnd.api+json; charset=utf-8"]], "x"), "json");
  assert.equal(kindOf([["content-type", "text/html"]], '{"a":1}'), "html");
  assert.equal(kindOf([["content-type", "application/soap+xml"]], ""), "xml");
  assert.equal(kindOf([["content-type", "text/plain"]], ' \n{"a":1}'), "json");
  assert.equal(kindOf([], "[1]"), "json");
  assert.equal(kindOf([], "<?xml version='1.0'?><a/>"), "xml");
  assert.equal(kindOf([], "<!DOCTYPE html><title>x</title>"), "html");
  assert.equal(kindOf([], "<HTML>"), "html");
  assert.equal(kindOf([], "just words"), "text");
  assert.equal(kindOf([], ""), "text");
});

test("one-line XML is indented, with short elements kept on one line", () => {
  assert.equal(
    prettyXml('<?xml version="1.0"?><a x="1"><b>one</b><c/><d><e>two &amp; three</e></d><!-- note --></a>'),
    ['<?xml version="1.0"?>', '<a x="1">', "  <b>one</b>", "  <c/>", "  <d>", "    <e>two &amp; three</e>", "  </d>", "  <!-- note -->", "</a>"].join("\n"),
  );
  assert.equal(prettyXml("<a></a>"), "<a></a>");
  assert.equal(prettyXml("<a><![CDATA[1 < 2]]></a>"), "<a>\n  <![CDATA[1 < 2]]>\n</a>");
});

test("XML someone laid out, and anything that isn't XML, is left alone", () => {
  const laidOut = "<a>\n<b>1</b>\n</a>";
  assert.equal(prettyXml(laidOut), laidOut);
  assert.equal(prettyXml("plain"), "plain");
  assert.equal(prettyXml(""), "");
  assert.equal(format("<a><b/></a>", "html"), "<a><b/></a>", "HTML is never reflowed");
  assert.equal(format('{"a":[1]}', "json"), '{\n  "a": [\n    1\n  ]\n}');
  assert.equal(format("{not json", "json"), "{not json");
  assert.equal(format('{"a":1}', "text"), '{"a":1}');
});

test("JSON is split into keys, strings, numbers and words, and the pieces join back to the text", () => {
  const text = '{\n  "name": "a \\"b\\" c",\n  "n": -1.5e3,\n  "ok": true,\n  "none": null,\n  "list": [1, "x"]\n}';
  assert.equal(join(colour(text, "json")), text);
  assert.deepEqual(classes(text, "json"), [
    'tk-key:"name"', 'tk-str:"a \\"b\\" c"',
    'tk-key:"n"', "tk-num:-1.5e3",
    'tk-key:"ok"', "tk-lit:true",
    'tk-key:"none"', "tk-lit:null",
    'tk-key:"list"', "tk-num:1", 'tk-str:"x"',
  ]);
  // A string that looks like a number or contains a colon is still one string.
  assert.deepEqual(classes('{"a": "12: true"}', "json"), ['tk-key:"a"', 'tk-str:"12: true"']);
  // Cut off mid-string (a truncated body) still gives back every character.
  assert.equal(join(colour('{"a": "unfinished', "json")), '{"a": "unfinished');
});

test("markup is split into tags, attributes, values and comments, and the pieces join back to the text", () => {
  const text = '<!doctype html>\n<a href="x.html" data-n=\'2\' hidden>1 &lt; 2<br/><!-- c --></a>';
  assert.equal(join(colour(text, "html")), text);
  assert.deepEqual(classes(text, "html"), [
    "tk-tag:<!doctype", "tk-tag:>",
    "tk-tag:<a", "tk-attr:href", 'tk-str:"x.html"', "tk-attr:data-n", "tk-str:'2'", "tk-tag:>",
    "tk-tag:<br", "tk-tag:/>",
    "tk-com:<!-- c -->",
    "tk-tag:</a", "tk-tag:>",
  ]);
  // Text that stops mid-tag (a truncated body) still gives back every character.
  assert.equal(join(colour('<a href="x', "xml")), '<a href="x');
});

test("plain text and very large bodies are not coloured, and every character is kept", () => {
  assert.deepEqual(colour("hello", "text"), [{ text: "hello" }]);
  const big = '{"a": 1}'.repeat(MAX_COLOURED);
  assert.deepEqual(colour(big, "json"), [{ text: big }]);
  assert.deepEqual(colour("", "json"), []);
});

test("a preview keeps the doctype first and forbids loading anything from the network", () => {
  const doc = previewDoc("\n<!DOCTYPE html><html><body><img src='http://tracker.example/p.png'></body></html>");
  assert.match(doc, /^\s*<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">/);
  assert.ok(doc.endsWith("</html>"));
  assert.match(previewDoc("<p>hi</p>"), /^<meta http-equiv="Content-Security-Policy"[^>]*><p>hi<\/p>$/);
  assert.match(previewDoc(""), /^<meta /);
});

test("a body that isn't text comes as base64 and text stays text; base64 goes both ways", async () => {
  const { decodeBody, toBase64, fromBase64 } = await import("./body.ts");
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff]);
  assert.deepEqual(decodeBody(png), { body: "", bodyBase64: "iVBORw0KGgoA/w==" });
  assert.deepEqual(decodeBody(new TextEncoder().encode("héllo")), { body: "héllo" });
  assert.deepEqual(fromBase64(toBase64(png)), png);
  const big = new Uint8Array(200_000).map((_, i) => i % 251); // longer than one chunk of the conversion
  assert.deepEqual(fromBase64(toBase64(big)), big);
});

test("a body is saved under the name the server gave, else 'response' with the type's extension", async () => {
  const { fileNameFor } = await import("./body.ts");
  const h = (...pairs: [string, string][]) => pairs;
  assert.equal(fileNameFor(h(["Content-Disposition", 'attachment; filename="report 2026.pdf"'])), "report 2026.pdf");
  assert.equal(fileNameFor(h(["content-disposition", "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.txt"])), "résumé.txt");
  assert.equal(fileNameFor(h(["Content-Disposition", 'attachment; filename="../../etc/passwd"'])), "passwd"); // never a path
  assert.equal(fileNameFor(h(["Content-Type", "image/png"])), "response.png");
  assert.equal(fileNameFor(h(["Content-Type", "application/json; charset=utf-8"])), "response.json");
  assert.equal(fileNameFor(h(["Content-Type", "application/x-mystery"])), "response.bin");
  assert.equal(fileNameFor([]), "response.bin");
});

test("find marks every match, ignoring case, without overlaps", async () => {
  const { findRanges } = await import("./body.ts");
  assert.deepEqual(findRanges('{"Name": "ann", "name2": "ANN"}', "ann"), [[10, 13], [26, 29]]);
  assert.deepEqual(findRanges("aaaa", "aa"), [[0, 2], [2, 4]]);
  assert.deepEqual(findRanges("abc", ""), []);
  assert.deepEqual(findRanges("abc", "x"), []);
});
