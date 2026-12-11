import { test } from "node:test";
import assert from "node:assert/strict";
import { makeBundle, parseBundle } from "./bundle.ts";
import { parsePostman } from "./postman.ts";

const req = (url: string) => JSON.stringify({ method: "GET", url, headers: "", bodyType: "none", body: "" });

test("a bundle holds every request file as saved, and imports back unchanged", () => {
  const { text, skipped } = makeBundle("My API", [
    { path: "Get user", text: req("{{base}}/u") },
    { path: "admin/Delete", text: req("{{base}}/d") },
    { path: "broken", text: "{nope" },
  ]);
  assert.deepEqual(skipped, ["broken"]);
  assert.ok(text.endsWith("}\n"));
  const imp = parseBundle(text)!;
  assert.deepEqual([imp.kind, imp.name, imp.env, imp.notes], ["collection", "My API", null, []]);
  assert.deepEqual(imp.requests.map((r) => r.path), ["Get user", "admin/Delete"]);
  assert.deepEqual(imp.requests[1].file, JSON.parse(req("{{base}}/d")));
});

test("only a bundle is taken for one: Postman files and junk are left to the Postman importer", () => {
  const postman = JSON.stringify({ info: { name: "P", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item: [] });
  for (const other of ["", "nope", "[]", "null", "42", postman, JSON.stringify({ format: "other", requests: [] }), JSON.stringify({ format: "play-request-collection" }), JSON.stringify({ format: "play-request-collection", requests: {} })]) {
    assert.equal(parseBundle(other), null, other);
  }
  assert.equal(parsePostman(postman).kind, "collection"); // which the Postman importer still reads
});

test("a hand-edited bundle can't write outside the collection, and odd entries are counted, not trusted", () => {
  const imp = parseBundle(JSON.stringify({
    format: "play-request-collection", version: 1, name: "  ",
    requests: [{ path: "../evil", file: {} }, { path: "a/CON", file: {} }, { path: "ok", file: { url: "x" } }, { path: 5, file: {} }, { path: "no file" }, { path: "str", file: "text" }, null],
  }))!;
  assert.equal(imp.name, "Imported collection");
  assert.deepEqual(imp.requests.map((r) => r.path), ["Untitled/evil", "a/CON_", "ok"]);
  assert.deepEqual(imp.notes, ["4 entries in the file weren't requests and were left out."]);
  const one = parseBundle(JSON.stringify({ format: "play-request-collection", requests: [{ path: 1 }] }))!;
  assert.deepEqual(one.notes, ["1 entry in the file weren't requests and were left out."]);
});

test("what the folders share travels with the collection: the collection's own auth and each folder's", () => {
  const files = [{ path: "Get user", text: req("{{base}}/u") }, { path: "admin/Delete", text: req("{{base}}/d") }];
  const settings = (auth: unknown) => JSON.stringify({ auth }, null, 2);
  const { text, skipped } = makeBundle("My API", files, [
    { path: "", text: settings({ type: "bearer", token: "{{t}}" }) },
    { path: "admin", text: settings({ type: "none" }) },
    { path: "broken", text: "{nope" },
  ]);
  assert.deepEqual(skipped, ["broken/folder.json"]);
  const imp = parseBundle(text)!;
  assert.deepEqual(imp.folders, [{ path: "", auth: { type: "bearer", token: "{{t}}" } }, { path: "admin", auth: { type: "none" } }]);
  assert.deepEqual(imp.requests.map((r) => r.path), ["Get user", "admin/Delete"]);
  // A bundle with none has no `folders` at all, as before; a hand-edited one can't write outside the collection or smuggle odd entries in.
  assert.ok(!("folders" in JSON.parse(makeBundle("x", files).text)));
  assert.equal(parseBundle(makeBundle("x", files).text)!.folders, undefined);
  const odd = parseBundle(JSON.stringify({
    format: "play-request-collection", requests: [],
    folders: [{ path: "../evil", settings: { auth: { type: "basic" } } }, { path: "a", settings: { auth: "no" } }, { path: 5, settings: {} }, { path: "b", settings: { scripts: 1 } }, null],
  }))!;
  assert.deepEqual(odd.folders, [{ path: "Untitled/evil", auth: { type: "basic" } }]);
});

test("a folder's variables travel in the export too", () => {
  const { text } = makeBundle("V", [{ path: "a/r", text: req("x") }], [
    { path: "", text: JSON.stringify({ variables: ["base: https://x.io"] }) },
    { path: "a", text: JSON.stringify({ auth: { type: "none" }, variables: ["v: 1", "w: 2"] }) },
    { path: "b", text: JSON.stringify({ other: 1 }) },
  ]);
  assert.deepEqual(parseBundle(text)!.folders, [{ path: "", variables: "base: https://x.io" }, { path: "a", auth: { type: "none" }, variables: "v: 1\nw: 2" }]);
});
