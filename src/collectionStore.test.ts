import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkName, deleteRequest, listNames, listRequests, loadRequest, memoryStore, saveRequest } from "./collectionStore.ts";
import { openCollection } from "../cli/inputs.ts"; // walks a folder like the desktop app does

// Mirrors the tests in src-tauri/src/collections.rs, so the browser's store and the folder on disk follow the same rules.

test("names that could escape the folder or that Windows can't store are refused", () => {
  for (const bad of ["", "../x", "a/../b", "a\\b", ".hidden", "a/", "trailing.", " pad", "c:x", "a?", "CON", "a/nul.x", "Com1", "lpt9", "tab\there", "a/ /b"]) {
    assert.throws(() => checkName(bad), { message: `Invalid request name "${bad}": use letters, spaces and / for folders` }, JSON.stringify(bad));
  }
  for (const fine of ["users/Get user", "com10", "console", "a.con", "ünï/çode", "a b/c d"]) assert.doesNotThrow(() => checkName(fine), fine);
});

test("save, list, rename and delete: the same steps as the Rust test", async () => {
  const s = memoryStore();
  const root = "demo";
  await saveRequest(s, root, null, "b", "B1");
  await saveRequest(s, root, null, "users/a", "A1");
  await saveRequest(s, root, null, "A", "x");
  assert.deepEqual(await listRequests(s, root), ["A", "b", "users/a"]);

  // A new request may not take an existing name (case aside); saving under its own name overwrites.
  await assert.rejects(saveRequest(s, root, null, "b", "nope"), { message: 'A request named "b" already exists' });
  await assert.rejects(saveRequest(s, root, null, "B", "nope"), { message: 'A request named "B" already exists' });
  await saveRequest(s, root, "b", "b", "B2");
  assert.equal(await loadRequest(s, root, "b"), "B2");
  assert.equal(await loadRequest(s, root, "B"), "B2"); // names are case-insensitive, as on Windows and macOS

  // Rename/move keeps one request; moving onto another is refused and changes nothing.
  await saveRequest(s, root, "b", "users/b", "B3");
  assert.deepEqual(await listRequests(s, root), ["A", "users/a", "users/b"]);
  await assert.rejects(saveRequest(s, root, "users/b", "users/a", "clobber"), { message: 'A request named "users/a" already exists' });
  assert.equal(await loadRequest(s, root, "users/a"), "A1");
  assert.equal(await loadRequest(s, root, "users/b"), "B3");

  // A case-only rename renames, rather than being refused or leaving two.
  await saveRequest(s, root, "A", "a", "x2");
  assert.deepEqual(await listRequests(s, root), ["a", "users/a", "users/b"]);
  assert.equal(await loadRequest(s, root, "a"), "x2");

  await deleteRequest(s, root, "users/b");
  assert.deepEqual(await listRequests(s, root), ["a", "users/a"]);
});

test("problems are reported plainly and a collection is separate from every other", async () => {
  const s = memoryStore();
  await saveRequest(s, "one", null, "x", "1");
  assert.deepEqual(await listRequests(s, "two"), []);
  await assert.rejects(loadRequest(s, "one", "nope"), { message: `Can't find the request "nope"` });
  await assert.rejects(deleteRequest(s, "one", "nope"), { message: `Can't find the request "nope"` });
  await assert.rejects(loadRequest(s, "one", "../x"), /Invalid request name/);
  await assert.rejects(saveRequest(s, "one", "../old", "y", "2"), /Invalid request name "\.\.\/old"/);
  await assert.rejects(saveRequest(s, "one", null, "CON", "2"), /Invalid request name/);
  // Renaming a request that isn't there just saves the new one.
  await saveRequest(s, "one", "ghost", "y", "2");
  assert.deepEqual(await listRequests(s, "one"), ["x", "y"]);
  assert.equal(await loadRequest(s, "two", "x").catch(() => "missing"), "missing");
});

test("the list is in the same order as a folder on disk: files first (sorted with their extension), then sub-folders", () => {
  const names = ["a", "a-b", "A c", "a b", "zed", "Zed2", "b/x", "b/Sub/z", "b/s", "c/y", "com10", "ünï", "node_modules/skip", ".hidden/x", "b/.git/y"];
  const dir = mkdtempSync(join(tmpdir(), "play-request-order-"));
  try {
    for (const n of names) {
      const path = join(dir, ...n.split("/")) + ".req.json";
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "{}");
    }
    const onDisk = openCollection(dir).names;
    assert.deepEqual(listNames(names), onDisk);
    // The extension is part of the sort key, so "a-b" ('-' sorts before '.') comes before "a".
    assert.deepEqual(onDisk.slice(0, 4), ["a b", "A c", "a-b", "a"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a folder's settings are kept beside the requests: never listed, never in the way of a request, removed when blanked", async () => {
  const { loadFolder, saveFolder, folderSettings } = await import("./collectionStore.ts");
  const s = memoryStore();
  await saveRequest(s, "c", null, "users/a", "A");
  assert.equal(await loadFolder(s, "c", ""), ""); // nothing saved is blank, for the collection, a folder, and a folder that isn't there
  assert.equal(await loadFolder(s, "c", "users"), "");
  assert.equal(await loadFolder(s, "c", "nowhere"), "");
  await saveFolder(s, "c", "", '{"auth":1}');
  await saveFolder(s, "c", "users", '{"auth":2}');
  await saveFolder(s, "other", "users", '{"auth":3}');
  assert.deepEqual([await loadFolder(s, "c", ""), await loadFolder(s, "c", "users"), await loadFolder(s, "other", "users")], ['{"auth":1}', '{"auth":2}', '{"auth":3}']);
  assert.deepEqual(await listRequests(s, "c"), ["users/a"]); // not a request
  assert.deepEqual(await folderSettings(s, "c"), [["", '{"auth":1}'], ["users", '{"auth":2}']]);
  await saveRequest(s, "c", null, "users/folder", "x"); // a request called "folder" is a request, not the settings
  assert.deepEqual(await listRequests(s, "c"), ["users/a", "users/folder"]);
  assert.equal(await loadFolder(s, "c", "users"), '{"auth":2}');
  await saveFolder(s, "c", "users", "  \n"); // blank removes
  assert.equal(await loadFolder(s, "c", "users"), "");
  await saveFolder(s, "c", "users", ""); // and removing what isn't there is fine
  for (const bad of ["../x", "a/../b", ".git", "a//b", "a/", "CON"]) {
    await assert.rejects(loadFolder(s, "c", bad), /Invalid folder name/, bad);
    await assert.rejects(saveFolder(s, "c", bad, "{}"), /Invalid folder name/, bad);
  }
});
