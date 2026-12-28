import { test } from "node:test";
import assert from "node:assert/strict";
import { folderTree } from "./tree.ts";

test("request names become nested folders, each with its own requests", () => {
  const top = folderTree(["a/b/one", "a/two", "three", "a/b/four"]);
  assert.deepEqual(top.requests, [{ name: "three", path: "three" }]);
  const [a] = top.folders;
  assert.deepEqual([a.name, a.path, a.requests.map((r) => r.name)], ["a", "a", ["two"]]);
  assert.deepEqual([a.folders[0].path, a.folders[0].requests.map((r) => r.path)], ["a/b", ["a/b/one", "a/b/four"]]);
});
