import { test } from "node:test";
import assert from "node:assert/strict";
import { activeLines, allStrings, definedVars, kindOf, splitVars, undefinedVars } from "./highlight.ts";

test("splitVars cuts text into plain and variable pieces and loses nothing", () => {
  const text = "a {{one}}/{{two}}{{three}} b {{ spaced }} {{} {{unclosed {x} {{a{{b}}";
  const parts = splitVars(text);
  assert.equal(parts.map((p) => p.text).join(""), text);
  // `{{}` and `{{unclosed` are not variables (no closing braces); in `{{a{{b}}` only the inner, closed one is.
  assert.deepEqual(parts.filter((p) => p.name !== undefined).map((p) => p.name), ["one", "two", "three", " spaced ", "b"]);
  assert.deepEqual(splitVars("{{}}"), [{ text: "{{}}", name: "" }]); // an empty name is a variable that is never defined
  assert.deepEqual(splitVars(""), []);
  assert.deepEqual(splitVars("plain"), [{ text: "plain" }]);
});

test("definedVars: environment names, and names scripts set with a literal", () => {
  const d = definedVars("host: a\n// off: 1\ntoken: t", [
    `pm.variables.set("fromPre", 1); pm.environment.set('envSet', 2); pm.globals.set(\`glob\`, 3); pm.collectionVariables.set("coll", 4);
     postman.setEnvironmentVariable("legacy", 5); pm.environment.get("onlyRead"); pm.variables.set(computed, 6); pm.environment.set("it's", 7)`,
    `pm.environment.set( "fromTest" , 8)`,
  ]);
  assert.deepEqual([...d.env].sort(), ["host", "token"]);
  // "it's" is a fine name in double quotes; `computed` and the read-only get are not literal sets.
  assert.deepEqual([...d.script].sort(), ["coll", "envSet", "fromPre", "fromTest", "glob", "it's", "legacy"]);
});

test("kindOf: dynamic first, then environment, then script, else unknown", () => {
  const d = definedVars("host: a\n$guid: shadowed", [`pm.variables.set("s", 1); pm.variables.set("host", 1)`]);
  assert.equal(kindOf("$guid", d), "dynamic"); // as when sending
  assert.equal(kindOf("host", d), "env"); // a real environment variable beats a script-set one
  assert.equal(kindOf("s", d), "script");
  assert.equal(kindOf("$notAThing", d), "unknown");
  assert.equal(kindOf("", d), "unknown");
  assert.equal(kindOf("constructor", d), "unknown");
});

test("undefinedVars lists each missing name once, in order of appearance", () => {
  const d = definedVars("host: a", [`pm.variables.set("fromScript", 1)`]);
  assert.deepEqual(undefinedVars(["{{host}}/{{b}}/{{$guid}}", "{{fromScript}} {{a}} {{b}} {{$nope}} {{ host }}"], d), ["b", "a", "$nope", " host "]);
  assert.deepEqual(undefinedVars(["nothing here", ""], d), []);
});

test("allStrings and activeLines", () => {
  assert.deepEqual(allStrings({ type: "bearer", token: "{{t}}", nested: { list: ["{{x}}", 5, null] } }), ["bearer", "{{t}}", "{{x}}"]);
  assert.equal(activeLines("A: {{a}}\n  // B: {{b}}\n\nC: {{c}}"), "A: {{a}}\n\nC: {{c}}");
});
