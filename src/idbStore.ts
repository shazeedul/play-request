import type { FileStore } from "./collectionStore.ts";

/** Request files in the browser's IndexedDB: one record per request, keyed by [collection, name]. Opens on first use. */
export function indexedDbStore(): FileStore {
  const STORE = "requests";
  let opening: Promise<IDBDatabase> | undefined;
  const db = () =>
    (opening ??= new Promise((resolve, reject) => {
      const open = indexedDB.open("play-request", 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(new Error(`Can't open the browser's storage: ${open.error?.message ?? "unknown error"}`));
    }));

  // The promise settles when the transaction completes, i.e. when a write is really stored.
  async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const tx = (await db()).transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(new Error(`The browser's storage failed: ${tx.error?.message ?? "unknown error"}`));
    });
  }

  return {
    names: async (root) => (await run("readonly", (s) => s.getAllKeys(IDBKeyRange.bound([root, ""], [root, "￿"])))).map((k) => (k as [string, string])[1]),
    get: (root, name) => run<string | undefined>("readonly", (s) => s.get([root, name])),
    put: async (root, name, text) => void (await run("readwrite", (s) => s.put(text, [root, name]))),
    remove: async (root, name) => void (await run("readwrite", (s) => s.delete([root, name]))),
  };
}
