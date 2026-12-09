import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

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

  useEffect(() => {
    const refresh = () =>
      roots.forEach((root) =>
        invoke<string[]>("list_requests", { root }).then(
          (names) => setLists((l) => ({ ...l, [root]: names })),
          (err) => setLists((l) => ({ ...l, [root]: String(err) })),
        ),
      );
    refresh();
    window.addEventListener("focus", refresh); // pick up edits made outside the app (git pull, file explorer)
    return () => window.removeEventListener("focus", refresh);
  }, [roots, version]);

  async function add() {
    const dir = await open({ directory: true, title: "Open collection folder" });
    if (typeof dir === "string" && !roots.includes(dir)) setRoots([...roots, dir]);
  }

  return (
    <aside>
      <div className="actions">
        <button type="button" onClick={add}>
          Open collection folder
        </button>
        {extra}
      </div>
      {roots.map((root) => {
        const list = lists[root];
        const label = folderName(root);
        return (
          <section key={root}>
            <div className="collection">
              <strong title={root}>{label}</strong>
              <button type="button" title="Run this collection" aria-label={`Run ${label}`} onClick={() => onRun(root)}>
                ▶
              </button>
              <button type="button" title="Mock server from this collection's saved examples" aria-label={`Mock ${label}`} onClick={() => onMock(root)}>
                Mock
              </button>
              <button type="button" title="New request" aria-label={`New request in ${label}`} onClick={() => onNew(root)}>
                +
              </button>
              <button
                type="button"
                title="Close (files stay on disk)"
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
