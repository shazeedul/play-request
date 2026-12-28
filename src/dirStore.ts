// A collection that is a real folder, reached through the browser's File System Access API (Chromium). The files are the
// desktop app's: `<folder>/<name>.req.json`, with what a folder shares in `folder.json`, so git and the desktop app can
// use the same folder.
import type { FileStore } from "./collectionStore.ts";

/** The parts of a FileSystemDirectoryHandle this needs, so tests can stand one up in memory. */
export type DirHandle = {
  entries(): AsyncIterable<[string, { kind: "file" | "directory" }]>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    getFile(): Promise<{ text(): Promise<string> }>;
    createWritable(): Promise<{ write(text: string): Promise<void>; close(): Promise<void> }>;
  }>;
  removeEntry(name: string): Promise<void>;
};

const EXT = ".req.json";

/** `a/b/name` is the file `name.req.json` in a/b; the key `a/.folder` is a/folder.json. */
function fileOf(name: string): [string[], string] {
  const parts = name.split("/");
  const last = parts.pop()!;
  return [parts, last === ".folder" ? "folder.json" : last + EXT];
}

export function dirStore(rootHandle: (root: string) => Promise<DirHandle>): FileStore {
  async function folderOf(root: string, parts: string[], create = false) {
    let dir = await rootHandle(root);
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
    return dir;
  }
  const missing = (e: unknown) => (e as { name?: string })?.name === "NotFoundError";

  return {
    async names(root) {
      const out: string[] = [];
      const walk = async (dir: DirHandle, prefix: string) => {
        for await (const [name, entry] of dir.entries()) {
          if (entry.kind === "directory") {
            if (!name.startsWith(".") && name !== "node_modules") await walk(await dir.getDirectoryHandle(name), `${prefix}${name}/`);
          } else if (name === "folder.json") out.push(`${prefix}.folder`);
          else if (name.endsWith(EXT)) out.push(prefix + name.slice(0, -EXT.length));
        }
      };
      await walk(await rootHandle(root), "");
      return out;
    },
    async get(root, name) {
      const [parts, file] = fileOf(name);
      try {
        return await (await (await (await folderOf(root, parts)).getFileHandle(file)).getFile()).text();
      } catch (e) {
        if (missing(e)) return undefined;
        throw e;
      }
    },
    async put(root, name, text) {
      const [parts, file] = fileOf(name);
      const out = await (await (await folderOf(root, parts, true)).getFileHandle(file, { create: true })).createWritable();
      await out.write(text);
      await out.close();
    },
    async remove(root, name) {
      const [parts, file] = fileOf(name);
      try {
        await (await folderOf(root, parts)).removeEntry(file);
      } catch (e) {
        if (!missing(e)) throw e;
      }
    },
  };
}
