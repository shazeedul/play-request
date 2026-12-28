import { useEffect, useState } from "react";
import { folderName } from "./Collections";
import { host } from "./host";
import { foldersAbove, parseFolder, updateFolder } from "./inherit";
import { ScriptEditor } from "./Script";

/**
 * Under a request's script: the script of the collection or of a folder above it, which runs for every request below.
 * Saved in that folder's `folder.json`.
 */
export function FolderScripts({ root, name, kind, onSaved }: { root: string | null; name: string; kind: "prerequest" | "test"; onSaved: () => void }) {
  const levels = foldersAbove(name).reverse(); // the collection first, then down to the request's own folder
  const [level, setLevel] = useState(levels[levels.length - 1]);
  const [script, setScript] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const shown = levels.includes(level) ? level : levels[levels.length - 1];
  const key = kind === "test" ? "testScript" : "preScript";

  useEffect(() => {
    setScript(null);
    setMsg(null);
    if (root === null || !open) return;
    let current = true;
    host.loadFolder(root, shown).then(
      (text) => {
        try {
          if (current) setScript(parseFolder(text, shown)[key] ?? "");
        } catch (err) {
          setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
        }
      },
      (err) => current && setMsg({ text: String(err), bad: true }),
    );
    return () => {
      current = false;
    };
  }, [root, shown, key, open]);

  if (root === null) return <p className="hint">Save this request in a collection to add scripts its folders and the collection share.</p>;

  async function save() {
    if (root === null || script === null) return;
    try {
      const now = await host.loadFolder(root, shown); // read again, so what else is in the file is kept
      await host.saveFolder({ root, folder: shown, content: updateFolder(now, shown, { [key]: script }) });
      setMsg({ text: `Saved for ${shown ? `the folder "${shown}"` : "the collection"}.` });
      onSaved();
    } catch (err) {
      setMsg({ text: String(err), bad: true });
    }
  }

  return (
    <details className="inherit" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Scripts for the collection or a folder (they run first)</summary>
      <div className="bar">
        <select aria-label="Script for" value={shown} onChange={(e) => setLevel(e.target.value)}>
          {levels.map((l) => (
            <option key={l} value={l}>
              {l === "" ? `The collection (${folderName(root)})` : `Folder ${l}`}
            </option>
          ))}
        </select>
      </div>
      {script !== null && (
        <>
          <ScriptEditor kind={kind} value={script} onChange={setScript} />
          <button type="button" onClick={save}>
            Save for {shown ? "this folder" : "the collection"}
          </button>
        </>
      )}
      {msg && (
        <p className={msg.bad ? "error" : "hint"} role="status">
          {msg.text}
        </p>
      )}
    </details>
  );
}
