import { test } from "node:test";
import assert from "node:assert/strict";
import { applyVarChanges, oneLine, parseVars, withLocals } from "./vars.ts";

test("withLocals puts local variables first so they win", () => {
  const text = withLocals("a: env\nb: 2", { a: "local", c: "x\ny" });
  assert.equal(text, "a: local\nc: x y\na: env\nb: 2");
  assert.deepEqual(parseVars(text).find(([k]) => k === "a"), ["a", "local"]);
  assert.equal(withLocals("a: 1", {}), "a: 1");
});

test("parseVars follows the same rules as the Rust parser", () => {
  assert.deepEqual(
    parseVars("a: 1\n// b: 2\n\n  c :  x: y \nflag\n: nokey\r\nd:"),
    [["a", "1"], ["c", "x: y"], ["flag", ""], ["d", ""]],
  );
});

test("applyVarChanges edits in place, keeps comments, appends new, drops removed", () => {
  const text = "// my env\nhost: a.io\ntoken: old\n\nhost: duplicate.io\nkeep: 1\n";
  const out = applyVarChanges(text, { set: { token: "new", host: "b.io", extra: "line1\nline2" }, unset: ["keep"] });
  // The blank line only separated the duplicate and `keep`, both gone, so it is trailing and trimmed before appending.
  assert.equal(out, "// my env\nhost: b.io\ntoken: new\nextra: line1 line2");
  // A commented-out variable is not a variable: setting it adds a real line.
  assert.equal(applyVarChanges("// token: x", { set: { token: "y" }, unset: [] }), "// token: x\ntoken: y");
  assert.equal(applyVarChanges("", { set: { a: "1" }, unset: [] }), "a: 1");
  assert.equal(applyVarChanges("a: 1", { set: {}, unset: ["a"] }), "");
  assert.equal(applyVarChanges("a: 1\nb: 2", { set: {}, unset: [] }), "a: 1\nb: 2");
  assert.equal(oneLine("x\r\n  y\n\nz"), "x y z");
});

test("maskVars hides every value but keeps names, comments and blank lines, and not how long a value is", async () => {
  const { maskVars } = await import("./vars.ts");
  assert.equal(maskVars("token: abc123\n// note: keep\n\nurl: https://x.io:8443/a\nempty:\n  key :  v  \nflag"), "token: ••••••••\n// note: keep\n\nurl: ••••••••\nempty:\n  key : ••••••••\nflag");
  assert.equal(maskVars(""), "");
});
