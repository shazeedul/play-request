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
