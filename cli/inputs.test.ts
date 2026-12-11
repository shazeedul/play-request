import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCollection, readData, readEnvironment } from "./inputs.ts";
import { UsageError } from "./errors.ts";

const tmp = mkdtempSync(join(tmpdir(), "play-request-inputs-"));
const put = (rel: string, text = "{}") => {
  const path = join(tmp, ...rel.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
};

test("a collection folder lists requests in the order the app does: a folder's files first (case-insensitive), then its sub-folders; dot folders and node_modules are skipped", async () => {
  for (const f of ["b.req.json", "A.req.json", "c.req.json", ".hidden.req.json", "notes.txt", "node_modules/x.req.json", ".git/y.req.json", "Sub/z.req.json", "Sub/Deep/y.req.json", "aaa/first.req.json"]) put("coll/" + f);
  const source = openCollection(join(tmp, "coll"));
  assert.deepEqual(source.names, ["A", "b", "c", "aaa/first", "Sub/z", "Sub/Deep/y"]);
  assert.equal(source.label, "coll");
  put("coll/b.req.json", '{"method":"POST","url":"x"}');
  assert.deepEqual(await source.load("b"), { method: "POST", url: "x" });
});

test("a Postman collection file, an environment file and a data file", async () => {
  const collection = put("pm.json", JSON.stringify({ info: { name: "Demo", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, variable: [{ key: "k", value: "v" }], item: [{ name: "One", request: { method: "GET", url: "http://x" } }] }));
  const env = put("env.json", JSON.stringify({ name: "E", values: [{ key: "a", value: "1", enabled: true }] }));
  const source = openCollection(collection);
  // The collection's own variables are its scope (read like a folder's), not part of the environment.
  assert.deepEqual([source.label, source.names, source.vars], ["Demo", ["One"], ""]);
  assert.deepEqual(JSON.parse(await source.loadFolder("")).variables, ["k: v"]);
  assert.equal(readEnvironment(env), "a: 1");
  assert.equal(readEnvironment(put("env.txt", "﻿a: 1\nb: 2")), "a: 1\nb: 2"); // plain text is used as is, minus a BOM
  assert.deepEqual(readData(put("d.csv", "name,age\nAnn,3\n")), [{ name: "Ann", age: "3" }]);

  assert.throws(() => openCollection(env), (e) => e instanceof UsageError && /is a Postman environment, not a collection/.test(e.message));
  assert.throws(() => readEnvironment(collection), (e) => e instanceof UsageError && /is a collection, not an environment/.test(e.message));
  assert.throws(() => openCollection(put("junk.json", "nope")), (e) => e instanceof UsageError && /isn't a collection folder or a Postman collection/.test(e.message));
  assert.throws(() => openCollection(join(tmp, "missing")), (e) => e instanceof UsageError && /Can't find/.test(e.message));
  assert.throws(() => readEnvironment(join(tmp, "missing.txt")), (e) => e instanceof UsageError && /Can't read the environment file/.test(e.message));
  assert.throws(() => readData(put("bad.json", "{nope")), (e) => e instanceof UsageError && /isn't valid JSON/.test(e.message));
  rmSync(tmp, { recursive: true, force: true });
});
