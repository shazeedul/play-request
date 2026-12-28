import { useEffect, useState } from "react";
import type { Folder } from "./tree";

type Props = {
  folder: Folder;
  /** The saved name of the shown request, if it is in this collection. */
  current: string | null;
  onOpen: (name: string) => void;
};

/** One level of a collection: its folders, then its requests. */
export function CollectionTree({ folder, current, onOpen }: Props) {
  return (
    <ul>
      {folder.folders.map((f) => (
        <FolderRow key={f.path} folder={f} current={current} onOpen={onOpen} />
      ))}
      {folder.requests.map((r) => (
        <li key={r.path}>
          <button type="button" title={r.path} aria-current={current === r.path} onClick={() => onOpen(r.path)}>
            {r.name}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Closed until asked, but opened when the shown request is inside, so it can be seen. */
function FolderRow({ folder, current, onOpen }: Props) {
  const holds = current !== null && current.startsWith(folder.path + "/");
  const [open, setOpen] = useState(holds);
  useEffect(() => {
    if (holds) setOpen(true);
  }, [current]);

  return (
    <li>
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary title={folder.path}>{folder.name}</summary>
        <CollectionTree folder={folder} current={current} onOpen={onOpen} />
      </details>
    </li>
  );
}
