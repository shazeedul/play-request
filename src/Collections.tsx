import { useEffect, useState, type ReactNode } from "react";
import { makeBundle } from "./bundle";
import { download } from "./download";
import { host } from "./host";
import { isFolderPath } from "./hostAgent";
import { foldersAbove } from "./inherit";
import { fileSafe } from "./postman";

const KEY = "collections";

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Open collection folders, remembered across restarts. */
export function useCollectionRoots() {
  const [roots, setRoots] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(roots)), [roots]);
  return [roots, setRoots] as const;
}

type Props = {
  roots: string[];
  setRoots: (roots: string[]) => void;
  /** Bump to re-read the folders after a save or delete. */
  version: number;
  current: { root: string | null; saved: string | null };
  onOpen: (root: string, name: string) => void;
  onNew: (root: string) => void;
  /** Open the collection runner for this collection. */
  onRun: (root: string) => void;
  /** Open the mock server for this collection. */
  onMock: (root: string) => void;
  /** Extra controls shown under the "Open collection folder" button. */
  extra?: ReactNode;
};

export function Collections({ roots, setRoots, version, current, onOpen, onNew, onRun, onMock, extra }: Props) {
  // Request names per folder, or the error text if the folder can't be read.
  const [lists, setLists] = useState<Record<string, string[] | string>>({});
  const [note, setNote] = useState("");
  // Read while drawing: in a browser it changes when the local agent connects.
  const engine = host.platform.engine;

  useEffect(() => {
    const refresh = () =>
      roots.forEach((root) =>
        host.listRequests(root).then(
          (names) => setLists((l) => ({ ...l, [root]: names })),
          (err) => setLists((l) => ({ ...l, [root]: String(err) })),
        ),
      );
    refresh();
    window.addEventListener("focus", refresh); // pick up edits made outside the app (git pull, file explorer)
    return () => window.removeEventListener("focus", refresh);
  }, [roots, version]);

  async function add() {
    const dir = await host.pickFolder(engine ? "Open collection folder" : "Name of the collection to create or open");
    if (dir && !roots.includes(dir)) setRoots([...roots, dir]);
  }

  // The web app keeps collections in the browser, so this is how a copy gets out: one file with every request.
  async function exportCollection(root: string, label: string) {
    try {
      const names = await host.listRequests(root);
      const files = await Promise.all(names.map(async (path) => ({ path, text: await host.loadRequest(root, path) })));
      // What the folders share (their auth) goes with it: every folder a request is in, and the collection itself.
      const above = [...new Set(names.flatMap(foldersAbove))].sort();
      const folders = (await Promise.all(above.map(async (path) => ({ path, text: await host.loadFolder(root, path) })))).filter((f) => f.text.trim());
      const { text, skipped } = makeBundle(label, files, folders);
      download(`${fileSafe(label)}.play-request.json`, text);
      setNote(`Exported ${label}: ${files.length - skipped.length} request(s).${skipped.length ? ` Left out because the file isn't valid JSON: ${skipped.join(", ")}.` : ""}`);
    } catch (err) {
      setNote(String(err));
    }
  }

  return (
    <aside>
      <div className="actions">
        <button type="button" onClick={add}>
          {engine ? "Open collection folder" : "Add collection"}
        </button>
        {extra}
      </div>
      {!engine && <p className="hint">Collections are kept in this browser. Export one to keep a copy; clearing the browser's site data deletes them.</p>}
      {note && (
        <p className="hint" role="status">
          {note}
        </p>
      )}
      {roots.map((root) => {
        const list = lists[root];
        const label = folderName(root);
        const onDisk = isFolderPath(root); // a folder on the computer (the desktop app, or the local agent) or one kept in the browser
        return (
          <section key={root}>
            <div className="collection">
              <strong title={root}>{label}</strong>
              <button type="button" title="Run this collection" aria-label={`Run ${label}`} onClick={() => onRun(root)}>
                ▶
              </button>
              {engine && onDisk && (
                <button type="button" title="Mock server from this collection's saved examples" aria-label={`Mock ${label}`} onClick={() => onMock(root)}>
                  Mock
                </button>
              )}
              {!onDisk && (
                <button type="button" title="Download this collection as one file" aria-label={`Export ${label}`} onClick={() => exportCollection(root, label)}>
                  Export
                </button>
              )}
              <button type="button" title="New request" aria-label={`New request in ${label}`} onClick={() => onNew(root)}>
                +
              </button>
              <button
                type="button"
                title={onDisk ? "Close (files stay on disk)" : "Close (the collection stays in this browser)"}
                aria-label={`Close ${label}`}
                onClick={() => setRoots(roots.filter((r) => r !== root))}
              >
                ×
              </button>
            </div>
            {typeof list === "string" ? (
              <p className="error">{list}</p>
            ) : (
              <ul>
                {list?.map((name) => (
                  <li key={name}>
                    <button
                      type="button"
                      aria-current={current.root === root && current.saved === name}
                      onClick={() => onOpen(root, name)}
                    >
                      {name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </aside>
  );
}
