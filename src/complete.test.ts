import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCompletion, candidates, completionContext, placeMenu } from "./complete.ts";
import { definedVars } from "./highlight.ts";

// "|" marks the caret in these examples.
const at = (marked: string) => {
  const caret = marked.indexOf("|");
  return completionContext(marked.replace("|", ""), caret);
};

test("completionContext: where a variable is being typed", () => {
  assert.deepEqual(at("{{|"), { start: 0, end: 2, query: "" });
  assert.deepEqual(at("https://{{ho|"), { start: 8, end: 12, query: "ho" });
  assert.deepEqual(at("{{host}} and {{u|"), { start: 13, end: 16, query: "u" });
  assert.deepEqual(at("{{ spaced|"), { start: 0, end: 9, query: " spaced" });
  // Caret inside an existing token: the whole token is the thing to replace.
  assert.deepEqual(at("{{ho|st}}/x"), { start: 0, end: 8, query: "ho" });
  assert.deepEqual(at("{{|host}}"), { start: 0, end: 8, query: "" });
  assert.deepEqual(at("a{{b|}} {{c}}"), { start: 1, end: 6, query: "b" });
  // `{{{`: the last pair is the one in use.
  assert.deepEqual(at("{{{|"), { start: 1, end: 3, query: "" });
});

test("completionContext: nothing to complete", () => {
  for (const marked of ["|", "plain|", "{|", "{x|", "{{host}}|", "{{host}} |", "{{host}}/a|", "{{a\n|", "x {{a}}{ |", "}}|", "{{a}}b}}|"]) {
    assert.equal(at(marked), null, marked);
  }
  assert.equal(completionContext("abc", 99), null);
});

test("candidates: environment, then script, then dynamic; prefix matches first", () => {
  const d = definedVars("host: a\nhostname: b\nuid: c", [`pm.variables.set("hostile", 1); pm.variables.set("uid", 2)`]);
  const all = candidates("", d);
  assert.deepEqual(all.slice(0, 5).map((c) => [c.name, c.kind]), [["host", "env"], ["hostname", "env"], ["uid", "env"], ["hostile", "script"], ["$guid", "dynamic"]]);
  assert.ok(all.length > 50 && new Set(all.map((c) => c.name)).size === all.length); // each name once ("uid" is not repeated as a script variable)
  // "ho" also appears inside a dynamic name ("Phone"), which is a match, but after the names that start with it.
  assert.deepEqual(candidates("ho", d).map((c) => c.name), ["host", "hostname", "hostile", "$randomPhoneNumber"]);
  assert.deepEqual(candidates("  ho ", d).map((c) => c.name), ["host", "hostname", "hostile", "$randomPhoneNumber"]); // spaces around the query don't matter
  const name = candidates("NAME", d).map((c) => c.name); // case-insensitive, and only "contains" matches here
  assert.equal(name[0], "hostname");
  assert.ok(name.includes("$randomFullName") && name.every((n) => n.toLowerCase().includes("name")));
  // A name that starts with the query beats one that only contains it, whatever order they were defined in.
  const order = candidates("ab", definedVars("xab: 1\nab: 2\nabc: 3", [])).filter((c) => c.kind === "env").map((c) => c.name);
  assert.deepEqual(order, ["ab", "abc", "xab"]);
  assert.deepEqual(candidates("$randomEm", d).map((c) => c.name), ["$randomEmail"]);
  assert.deepEqual(candidates("guid", d).map((c) => c.name), ["$guid"]);
  assert.deepEqual(candidates("zzzz", d), []);
  assert.equal(candidates("", definedVars("", [])).length, candidates("", definedVars("a: 1", [])).length - 1); // only dynamic ones when nothing is defined
});

test("applyCompletion puts the whole token in and the caret after it", () => {
  const apply = (marked: string, name: string) => {
    const caret = marked.indexOf("|");
    const text = marked.replace("|", "");
    const r = applyCompletion(text, completionContext(text, caret)!, name);
    return r.value.slice(0, r.caret) + "|" + r.value.slice(r.caret);
  };
  assert.equal(apply("{{|", "host"), "{{host}}|");
  assert.equal(apply("https://{{ho|/path", "host"), "https://{{host}}|/path");
  assert.equal(apply("{{ho|st}}/path", "host"), "{{host}}|/path"); // no doubled braces
  assert.equal(apply("{{|}} x", "uid"), "{{uid}}| x");
  assert.equal(apply("A: {{u|\nB: 1", "uid"), "A: {{uid}}|\nB: 1");
  assert.equal(apply("{{$rand|", "$randomInt"), "{{$randomInt}}|");
  assert.equal(apply("{{a}} {{b|", "c"), "{{a}} {{c}}|");
});

test("the list goes under the caret, flips above, and stays in the window", () => {
  const view = { width: 1000, height: 600 };
  const size = { width: 240, height: 220 };
  assert.deepEqual(placeMenu({ x: 100, top: 80, bottom: 100 }, size, view), { left: 100, top: 102, maxHeight: 220 });
  assert.deepEqual(placeMenu({ x: 100, top: 500, bottom: 520 }, size, view), { left: 100, top: 278, maxHeight: 220 });
  assert.equal(placeMenu({ x: 990, top: 80, bottom: 100 }, size, view).left, 752);
  assert.equal(placeMenu({ x: -50, top: 80, bottom: 100 }, size, view).left, 8);
  // room on neither side: the larger one, cut to fit
  assert.deepEqual(placeMenu({ x: 0, top: 90, bottom: 110 }, size, { width: 1000, height: 250 }), { left: 8, top: 112, maxHeight: 130 });
});
