import { test } from "node:test";
import assert from "node:assert/strict";
import * as store from "./collectionStore.ts";
import { renameFolder } from "./renameFolder.ts";

test("renaming a folder moves its requests and shared settings", async () => {
  const s = store.memoryStore();
  const host = {
    loadRequest: (r: string, n: string) => store.loadRequest(s, r, n),
    saveRequest: (a: { root: string; old: string | null; name: string; content: string }) => store.saveRequest(s, a.root, a.old, a.name, a.content),
    loadFolder: (r: string, f: string) => store.loadFolder(s, r, f),
    saveFolder: (a: { root: string; folder: string; content: string }) => store.saveFolder(s, a.root, a.folder, a.content),
  };
  for (const n of ["a/one", "a/b/two", "ab/three", "c/four"]) await store.saveRequest(s, "r", null, n, n);
  await store.saveFolder(s, "r", "a/b", "B");
  const names = await store.listRequests(s, "r");
  await assert.rejects(renameFolder(host, "r", names, "a", "c"), /already exists/);
  const moved = await renameFolder(host, "r", names, "a", "z");
  assert.deepEqual([...moved.values()].sort(), ["z/b/two", "z/one"]);
  assert.deepEqual(await store.listRequests(s, "r"), ["ab/three", "c/four", "z/one", "z/b/two"]);
  assert.equal(await store.loadFolder(s, "r", "z/b"), "B");
  assert.equal(await store.loadFolder(s, "r", "a/b"), "");
});
