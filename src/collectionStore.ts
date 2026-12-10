// Request files for a store that isn't a folder on disk (the web app keeps them in the browser). The rules are those of
// src-tauri/src/collections.rs: names use / for sub-folders, a bad name is refused, a new request can't take an
// existing name, and a list puts a folder's own requests before its sub-folders. Names are also case-insensitive, so
// a collection exported to a Windows or macOS disk keeps every request.

/** Where the text of each request lives, keyed by collection (`root`) and request name. */
export type FileStore = {
  names(root: string): Promise<string[]>;
  get(root: string, name: string): Promise<string | undefined>;
  put(root: string, name: string, text: string): Promise<void>;
  remove(root: string, name: string): Promise<void>;
};

const EXT = ".req.json"; // the order on disk is by file name, so lists sort with it too
const lower = (s: string) => s.toLowerCase();
const compare = (a: string, b: string) => (lower(a) < lower(b) ? -1 : lower(a) > lower(b) ? 1 : 0);

/** Throws for a name that could escape its folder or that Windows can't store (same rules as `request_path` in Rust). */
export function checkName(name: string): void {
  for (const part of name.split("/")) {
    const stem = lower(part.split(".")[0]);
    const bad =
      part === "" || part !== part.trim() || part.startsWith(".") || part.endsWith(".") ||
      /[\\:*?"<>|\u0000-\u001f\u007f-\u009f]/.test(part) ||
      /^(con|prn|aux|nul|(com|lpt)[1-9])$/.test(stem); // Windows device names, whatever the extension
    if (bad) throw new Error(`Invalid request name "${name}": use letters, spaces and / for folders`);
  }
}

type Dir = { files: string[]; dirs: Map<string, Dir> };

/** Request names in the order `list_requests` gives: each folder's own files first, then its sub-folders. */
export function listNames(all: string[]): string[] {
  const root: Dir = { files: [], dirs: new Map() };
  for (const name of all) {
    const parts = name.split("/");
    if (parts.some((p) => p.startsWith(".") || p === "node_modules")) continue; // the desktop list skips these too
    let dir = root;
    for (const p of parts.slice(0, -1)) {
      if (!dir.dirs.has(p)) dir.dirs.set(p, { files: [], dirs: new Map() });
      dir = dir.dirs.get(p)!;
    }
    dir.files.push(parts[parts.length - 1]);
  }
  const out: string[] = [];
  const walk = (dir: Dir, prefix: string) => {
    for (const f of [...dir.files].sort((a, b) => compare(a + EXT, b + EXT))) out.push(prefix + f);
    for (const d of [...dir.dirs.keys()].sort(compare)) walk(dir.dirs.get(d)!, `${prefix}${d}/`);
  };
  walk(root, "");
  return out;
}

/** The stored name that `name` refers to, ignoring case. */
const stored = async (store: FileStore, root: string, name: string) => (await store.names(root)).find((n) => lower(n) === lower(name));

export async function listRequests(store: FileStore, root: string): Promise<string[]> {
  return listNames(await store.names(root));
}

export async function loadRequest(store: FileStore, root: string, name: string): Promise<string> {
  checkName(name);
  const key = await stored(store, root, name);
  const text = key === undefined ? undefined : await store.get(root, key);
  if (text === undefined) throw new Error(`Can't find the request "${name}"`);
  return text;
}

/** Saves `content` as `name`. With `old` set to a different name this is a rename/move; never overwrites another request. */
export async function saveRequest(store: FileStore, root: string, old: string | null, name: string, content: string): Promise<void> {
  checkName(name);
  const names = await store.names(root);
  const find = (n: string) => names.find((x) => lower(x) === lower(n));
  let moved: string | undefined;
  if (old !== null && old !== name) {
    checkName(old);
    moved = find(old);
  }
  const existing = find(name);
  // Taking over an existing name is only fine when overwriting the same request (or renaming it by case alone).
  if (existing !== undefined && old !== name && !(moved !== undefined && lower(moved) === lower(existing))) {
    throw new Error(`A request named "${name}" already exists`);
  }
  await store.put(root, name, content); // written first, so a failure part-way leaves a copy rather than nothing
  for (const gone of new Set([moved, existing])) if (gone !== undefined && gone !== name) await store.remove(root, gone);
}

export async function deleteRequest(store: FileStore, root: string, name: string): Promise<void> {
  checkName(name);
  const key = await stored(store, root, name);
  if (key === undefined) throw new Error(`Can't find the request "${name}"`);
  await store.remove(root, key);
}

// A folder's settings (what its requests share) are kept like a file called `.folder` inside it. No request can have a name
// that starts with a dot, so this never clashes with one, and `listNames` skips dot names, so it never shows up in a list.
const folderKey = (folder: string) => (folder ? `${folder}/.folder` : ".folder");

function checkFolder(folder: string): void {
  if (folder === "") return; // the collection itself
  try {
    checkName(folder);
  } catch {
    throw new Error(`Invalid folder name "${folder}": use letters, spaces and / for folders`);
  }
}

/** The text of a folder's settings (`""` is the collection itself), or `""` when it has none. */
export async function loadFolder(store: FileStore, root: string, folder: string): Promise<string> {
  checkFolder(folder);
  return (await store.get(root, folderKey(folder))) ?? "";
}

/** Saves a folder's settings; blank `content` removes them. */
export async function saveFolder(store: FileStore, root: string, folder: string, content: string): Promise<void> {
  checkFolder(folder);
  if (content.trim() === "") return store.remove(root, folderKey(folder));
  await store.put(root, folderKey(folder), content);
}

/** Every folder's settings in a collection as `[folder, text]`, for exporting it. */
export async function folderSettings(store: FileStore, root: string): Promise<[string, string][]> {
  const out: [string, string][] = [];
  for (const key of await store.names(root)) {
    if (key !== ".folder" && !key.endsWith("/.folder")) continue;
    const text = await store.get(root, key);
    if (text) out.push([key === ".folder" ? "" : key.slice(0, -"/.folder".length), text]);
  }
  return out.sort(([a], [b]) => compare(a, b));
}

/** A store in memory: for tests, and as a fallback where the browser has no storage. */
export function memoryStore(): FileStore {
  const data = new Map<string, Map<string, string>>();
  const of = (root: string) => data.get(root) ?? data.set(root, new Map()).get(root)!;
  return {
    names: async (root) => [...of(root).keys()],
    get: async (root, name) => of(root).get(name),
    put: async (root, name, text) => void of(root).set(name, text),
    remove: async (root, name) => void of(root).delete(name),
  };
}
