import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteRequest, listRequests, loadFolder, loadRequest, saveFolder, saveRequest } from "./collectionStore.ts";
import { dirStore, type DirHandle } from "./dirStore.ts";

type Tree = { [name: string]: string | Tree };
const notFound = () => Object.assign(new Error("not found"), { name: "NotFoundError" });

function handle(tree: Tree): DirHandle {
  return {
    async *entries() {
      for (const [n, v] of Object.entries(tree)) yield [n, { kind: typeof v === "string" ? "file" : "directory" }] as const;
    },
    async getDirectoryHandle(n, o) {
      if (!(n in tree)) {
        if (!o?.create) throw notFound();
        tree[n] = {};
      }
      return handle(tree[n] as Tree);
    },
    async getFileHandle(n, o) {
      if (!(n in tree) && !o?.create) throw notFound();
      return {
        getFile: async () => ({ text: async () => tree[n] as string }),
        createWritable: async () => ({ write: async (t: string) => void (tree[n] = t), close: async () => {} }),
      };
    },
    removeEntry: async (n) => void delete tree[n],
  };
}

test("a folder on disk holds the desktop app's files", async () => {
  const disk: Tree = { "Get.req.json": "{}", "notes.txt": "x", ".git": { "a.req.json": "no" }, users: { "folder.json": "F" } };
  const store = dirStore(async () => handle(disk));
  await saveRequest(store, "r", null, "users/Add", "A");
  assert.deepEqual(await listRequests(store, "r"), ["Get", "users/Add"]);
  assert.equal((disk.users as Tree)["Add.req.json"], "A");
  assert.equal(await loadRequest(store, "r", "users/add"), "A");
  assert.equal(await loadFolder(store, "r", "users"), "F");
  await saveFolder(store, "r", "", "root");
  assert.equal(disk["folder.json"], "root");
  await deleteRequest(store, "r", "users/Add");
  assert.deepEqual(Object.keys(disk.users as Tree), ["folder.json"]);
});
