// The folders the user has opened in the web app. A page may not keep a folder's path, only its handle, which the browser
// lets it store in IndexedDB; a collection is then known as `dir:/<folder name>`.
import type { DirHandle } from "./dirStore.ts";

type Handle = DirHandle & {
  name: string;
  isSameEntry(other: unknown): Promise<boolean>;
  queryPermission(o: { mode: "readwrite" }): Promise<string>;
  requestPermission(o: { mode: "readwrite" }): Promise<string>;
};

const STORE = "dirs";
export const isDirRoot = (root: string) => root.startsWith("dir:/");
export const canOpenFolders = () => "showDirectoryPicker" in globalThis;

async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("play-request-folders", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const tx = db.transaction(STORE, mode);
  const request = work(tx.objectStore(STORE));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => (db.close(), resolve(request.result));
    tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
  });
}

const stored = async (root: string) => (await run<Handle | undefined>("readonly", (s) => s.get(root))) ?? null;

/** The handle of an open folder, ready to use. Throws when the browser wants to be asked again (after a restart). */
export async function folderHandle(root: string): Promise<DirHandle> {
  const handle = await stored(root);
  if (!handle) throw new Error("This folder isn't remembered by this browser any more. Close it and open it again.");
  if ((await handle.queryPermission({ mode: "readwrite" })) !== "granted") throw new Error("Allow access to this folder to see its requests.");
  return handle;
}

/** Asks the browser for access again; it only does so in answer to a click. */
export async function allowFolder(root: string): Promise<boolean> {
  return (await (await stored(root))?.requestPermission({ mode: "readwrite" })) === "granted";
}

/** Keeps a folder's handle and gives the collection name it is opened under. */
export async function rememberFolder(handle: Handle): Promise<string> {
  for (let n = 1; ; n++) {
    const root = `dir:/${handle.name}${n > 1 ? ` ${n}` : ""}`;
    const other = await stored(root);
    if (other && !(await other.isSameEntry(handle))) continue;
    await run("readwrite", (s) => s.put(handle, root));
    return root;
  }
}

/** The browser's folder chooser; null if cancelled. */
export async function pickDiskFolder(): Promise<string | null> {
  try {
    const picker = (globalThis as unknown as { showDirectoryPicker(o: object): Promise<Handle> }).showDirectoryPicker;
    return await rememberFolder(await picker({ mode: "readwrite" }));
  } catch (e) {
    if ((e as { name?: string }).name === "AbortError") return null;
    throw e;
  }
}
