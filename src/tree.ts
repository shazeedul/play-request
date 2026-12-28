// The sidebar's folder tree, built from request names (`folder/sub/name`).

export type Folder = { name: string; path: string; folders: Folder[]; requests: { name: string; path: string }[] };

/** The top of a collection (`path` ""). Folders and requests keep the order the names are listed in. */
export function folderTree(names: string[]): Folder {
  const top: Folder = { name: "", path: "", folders: [], requests: [] };
  for (const path of names) {
    const parts = path.split("/");
    const name = parts.pop()!;
    let at = top;
    for (const part of parts) {
      let next = at.folders.find((f) => f.name === part);
      if (!next) at.folders.push((next = { name: part, path: at.path ? `${at.path}/${part}` : part, folders: [], requests: [] }));
      at = next;
    }
    at.requests.push({ name, path });
  }
  return top;
}
