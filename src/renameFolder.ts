import type { Host } from "./host";
import { checkName } from "./collectionStore.ts";

type Files = Pick<Host, "loadRequest" | "saveRequest" | "loadFolder" | "saveFolder">;

/**
 * Renames a folder by moving each of its requests, then what it and its sub-folders share. `names` is the collection's
 * list. Returns the new name of every request that moved.
 */
export async function renameFolder(host: Files, root: string, names: string[], from: string, to: string): Promise<Map<string, string>> {
  checkName(to);
  const lower = (s: string) => s.toLowerCase();
  // A change of case only is the same folder to Windows and macOS: go through a name in between.
  if (lower(from) === lower(to)) throw new Error("The new name differs only in capital letters; rename to something else first.");
  if (lower(to).startsWith(lower(from) + "/")) throw new Error("A folder can't move into itself.");
  if (names.some((n) => lower(n).startsWith(lower(to) + "/"))) throw new Error(`A folder named "${to}" already exists`);

  const moved = new Map(names.filter((n) => n.startsWith(from + "/")).map((n) => [n, to + n.slice(from.length)]));
  const folders = new Set([from]);
  for (const n of moved.keys()) {
    const parts = n.split("/");
    for (let i = from.split("/").length + 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  for (const [old, name] of moved) await host.saveRequest({ root, old, name, content: await host.loadRequest(root, old) });
  for (const folder of folders) {
    const content = await host.loadFolder(root, folder);
    if (!content.trim()) continue;
    await host.saveFolder({ root, folder: to + folder.slice(from.length), content });
    await host.saveFolder({ root, folder, content: "" });
  }
  return moved;
}
