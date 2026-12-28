import { useEffect, useState } from "react";
import { host } from "./host";
import type { Folder } from "./tree";

type Props = {
  root: string;
  folder: Folder;
  /** The saved name of the shown request, if it is in this collection. */
  current: string | null;
  /** Bumped when requests change, so method labels are read again. */
  version: number;
  onOpen: (name: string) => void;
  /** Starts a new request inside a folder. */
  onNew: (folder: string) => void;
  onRename: (folder: string, to: string) => Promise<void>;
};

/** One level of a collection: its folders, then its requests. */
export function CollectionTree(props: Props) {
  return (
    <ul>
      {props.folder.folders.map((f) => (
        <FolderRow key={f.path} {...props} folder={f} />
      ))}
      {props.folder.requests.map((r) => (
        <li key={r.path}>
          <button type="button" title={r.path} aria-current={props.current === r.path} onClick={() => props.onOpen(r.path)}>
            <Method root={props.root} name={r.path} version={props.version} />
            {r.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A request's method, read from its file once it is on screen. */
function Method({ root, name, version }: { root: string; name: string; version: number }) {
  const [method, setMethod] = useState("");
  useEffect(() => {
    let live = true;
    host.loadRequest(root, name).then(
      (text) => {
        try {
          if (live) setMethod(String(JSON.parse(text).method || "GET"));
        } catch {
          if (live) setMethod("");
        }
      },
      () => {},
    );
    return () => void (live = false);
  }, [root, name, version]);
  return <span className="method" data-method={method}>{method === "DELETE" ? "DEL" : method === "OPTIONS" ? "OPT" : method}</span>;
}

/** Closed until asked, but opened when the shown request is inside, so it can be seen. */
function FolderRow(props: Props) {
  const { folder, current } = props;
  const holds = current !== null && current.startsWith(folder.path + "/");
  const [open, setOpen] = useState(holds);
  // The new name while renaming.
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (holds) setOpen(true);
  }, [current]);

  async function rename() {
    const above = folder.path.slice(0, -folder.name.length);
    if (name?.trim() && name.trim() !== folder.name) await props.onRename(folder.path, above + name.trim());
    setName(null);
  }

  return (
    <li className="folder">
      <span className="folder-actions">
        <button type="button" title="New request in this folder" aria-label={`New request in ${folder.path}`} onClick={() => props.onNew(folder.path)}>
          +
        </button>
        <button type="button" title="Rename folder" aria-label={`Rename ${folder.path}`} onClick={() => setName(folder.name)}>
          ✎
        </button>
      </span>
      {name !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <input autoFocus aria-label="Folder name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setName(null)} />
        </form>
      )}
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary title={folder.path}>{folder.name}</summary>
        <CollectionTree {...props} />
      </details>
    </li>
  );
}
