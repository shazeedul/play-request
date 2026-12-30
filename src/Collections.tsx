import { useEffect, useState, type ReactNode } from "react";
import { makeBundle } from "./bundle";
import { docsHtml } from "./docsHtml";
import { host } from "./host";
import { isFolderPath } from "./hostAgent";
import { foldersAbove } from "./inherit";
import { fileSafe } from "./postman";
import { toPostman } from "./postmanExport";
import { CollectionTree } from "./CollectionTree";
import { folderTree } from "./tree";
import { savedTheme, setTheme, type Theme } from "./theme";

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
  /** A new request, in a folder of the collection when one is named. */
  onNew: (root: string, folder?: string) => void;
  /** Renames a folder, with the open tabs following. Resolves to what went wrong, or null. */
  onRename: (root: string, names: string[], from: string, to: string) => Promise<string | null>;
  /** Open the collection runner for this collection. */
  onRun: (root: string) => void;
  /** Open the mock server for this collection. */
  onMock: (root: string) => void;
  onGit: (root: string) => void;
  /** Extra controls shown under the "Open collection folder" button. */
  extra?: ReactNode;
  /** Shown first in the sidebar, which no other panel hides. */
  top?: ReactNode;
  /** Shown under the collections (the history). */
  footer?: ReactNode;
};

export function Collections({ roots, setRoots, version, current, onOpen, onNew, onRename, onRun, onMock, onGit, top, extra, footer }: Props) {
  const [theme, chooseTheme] = useState(savedTheme);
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

  async function openDisk() {
    try {
      const dir = await host.openDiskFolder!();
      if (dir && !roots.includes(dir)) setRoots([...roots, dir]);
    } catch (err) {
      setNote(String(err));
    }
  }

  async function allow(root: string) {
    if (!(await host.allowFolder!(root))) return;
    const names = await host.listRequests(root);
    setLists((l) => ({ ...l, [root]: names }));
  }

  // The collection whose export choices are open.
  const [exportFor, setExportFor] = useState<string | null>(null);
  // Collections folded away by their name.
  const [folded, setFolded] = useState<string[]>([]);

  /**
   * A copy of a collection in one file: as a Postman Collection v2.1 (to open it in Postman or anything that reads
   * Postman's format), or in this app's own format (how a collection kept in the browser gets out). The desktop app asks
   * where to save it; a browser downloads it.
   */
  async function exportCollection(root: string, label: string, as: "postman" | "app" | "docs") {
    setExportFor(null);
    try {
      const names = await host.listRequests(root);
      const files = await Promise.all(names.map(async (path) => ({ path, text: await host.loadRequest(root, path) })));
      // What the folders share (auth, variables) goes with it: every folder a request is in, and the collection itself.
      const above = [...new Set(names.flatMap((n) => foldersAbove(n)))].sort();
      const folders = (await Promise.all(above.map(async (path) => ({ path, text: await host.loadFolder(root, path) })))).filter((f) => f.text.trim());
      let out: { text: string; notes: string[] };
      if (as === "postman") out = toPostman(label, files, folders);
      else if (as === "docs") out = docsHtml(label, files, folders);
      else {
        const { text, skipped } = makeBundle(label, files, folders);
        out = { text, notes: skipped.length ? [`Left out because the file isn't valid JSON: ${skipped.join(", ")}.`] : [] };
      }
      const name = `${fileSafe(label)}${{ postman: ".postman_collection.json", app: ".play-request.json", docs: "-docs.html" }[as]}`;
      const where = await host.saveFile(name, out.text);
      if (where === null) return setNote("");
      const what = { postman: "as a Postman Collection v2.1", app: "as one file for this app", docs: "as a documentation page" }[as];
      setNote([`Exported ${label} (${names.length} request(s)) ${what} to ${where}.`, ...out.notes].join(" "));
    } catch (err) {
      setNote(String(err));
    }
  }

  return (
    <aside>
      {top}
      <div className="actions">
        <button type="button" onClick={add}>
          {engine ? "Open collection folder" : "Add collection"}
        </button>
        {!engine && host.openDiskFolder && (
          <button type="button" title="A real folder on this computer, the same files the desktop app uses" onClick={openDisk}>
            Open folder
          </button>
        )}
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
              <strong title={root}>
                <button
                  type="button"
                  aria-expanded={!folded.includes(root)}
                  onClick={() => setFolded(folded.includes(root) ? folded.filter((r) => r !== root) : [...folded, root])}
                >
                  {folded.includes(root) ? "▸" : "▾"} {label}
                </button>
              </strong>
              <span className="collection-actions">
                <button type="button" title="Run this collection" aria-label={`Run ${label}`} onClick={() => onRun(root)}>
                  ▶
                </button>
                {engine && onDisk && (
                  <button type="button" title="Mock server from this collection's saved examples" aria-label={`Mock ${label}`} onClick={() => onMock(root)}>
                    Mock
                  </button>
                )}
                {engine && onDisk && (
                  <button type="button" title="Git status and commit" aria-label={`Git for ${label}`} onClick={() => onGit(root)}>
                    Git
                  </button>
                )}
                <button
                  type="button"
                  title="Save a copy of this collection in one file"
                  aria-label={`Export ${label}`}
                  aria-expanded={exportFor === root}
                  onClick={() => setExportFor(exportFor === root ? null : root)}
                >
                  Export
                </button>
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
              </span>
            </div>
            {exportFor === root && (
              <div className="export-choices" role="group" aria-label={`Export ${label} as`}>
                <button type="button" onClick={() => exportCollection(root, label, "postman")}>
                  Postman v2.1
                </button>
                <button type="button" onClick={() => exportCollection(root, label, "app")}>
                  This app's format
                </button>
                <button type="button" onClick={() => exportCollection(root, label, "docs")}>
                  HTML docs
                </button>
              </div>
            )}
            {typeof list === "string" ? (
              <>
                <p className="error">{list}</p>
                {host.allowFolder && root.startsWith("dir:/") && (
                  <button type="button" onClick={() => allow(root)}>
                    Allow access
                  </button>
                )}
              </>
            ) : (
              !folded.includes(root) && (
                <CollectionTree
                  root={root}
                  folder={folderTree(list ?? [])}
                  current={current.root === root ? current.saved : null}
                  version={version}
                  onOpen={(name) => onOpen(root, name)}
                  onNew={(folder) => onNew(root, folder)}
                  onRename={async (from, to) => setNote((await onRename(root, list ?? [], from, to)) ?? "")}
                />
              )
            )}
          </section>
        );
      })}
      {footer}
      <select
        className="theme"
        aria-label="Theme"
        value={theme}
        onChange={(e) => {
          setTheme(e.target.value as Theme);
          chooseTheme(e.target.value as Theme);
        }}
      >
        <option value="system">Theme: system</option>
        <option value="light">Theme: light</option>
        <option value="dark">Theme: dark</option>
      </select>
    </aside>
  );
}
