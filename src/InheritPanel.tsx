import { useEffect, useState } from "react";
import { AuthEditor, type Auth } from "./Auth";
import { folderName } from "./Collections";
import { host } from "./host";
import { foldersAbove, parseFolder, updateFolder, type Resolved } from "./inherit";

const LABELS: Record<string, string> = { none: "No auth", bearer: "Bearer token", basic: "Basic auth", digest: "Digest auth", ntlm: "NTLM auth", apiKey: "API key", oauth2: "OAuth 2.0" };
export const authLabel = (auth: unknown) => LABELS[(auth as { type?: string } | null)?.type ?? ""] ?? "Unknown auth";

/**
 * Under the Auth tab of a request that inherits: what it inherits and from where, and a way to change it for the
 * collection or any folder above the request. The settings are saved with the collection (in each folder's `folder.json`),
 * so every request that inherits follows them.
 */
export function InheritPanel({
  root, name, resolved, error, vars, onChanged, onToken,
}: {
  /** The collection the request is (or will be) saved in; null when there is none yet. */
  root: string | null;
  /** The request's name, whose folders are the ones above it. */
  name: string;
  resolved: Resolved | null;
  /** Why what it inherits couldn't be worked out (a folder file that is broken, say). */
  error: string;
  vars: string;
  /** A folder's settings were saved, so what the request inherits must be worked out again. */
  onChanged: () => void;
  onToken: () => void;
}) {
  const levels = foldersAbove(name).reverse(); // the collection first, then each folder going down to the request's own
  const [level, setLevel] = useState(levels[levels.length - 1]); // the nearest one is what you most likely want to change
  const [editing, setEditing] = useState<Auth | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const shown = levels.includes(level) ? level : levels[levels.length - 1]; // the request may have moved to other folders

  // Load what the chosen level has now.
  useEffect(() => {
    setEditing(null);
    setMsg(null);
    if (root === null) return;
    let current = true;
    host.loadFolder(root, shown).then(
      (text) => {
        if (!current) return;
        try {
          setEditing((parseFolder(text, shown).auth as Auth | undefined) ?? { type: shown === "" ? "none" : "inherit" });
        } catch (err) {
          setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
        }
      },
      (err) => current && setMsg({ text: String(err), bad: true }),
    );
    return () => {
      current = false;
    };
  }, [root, shown]);

  async function save() {
    if (root === null || editing === null) return;
    try {
      // Read again just before writing, so the folder's variables (or anything else in it) are kept as they are now.
      const now = await host.loadFolder(root, shown);
      await host.saveFolder({ root, folder: shown, content: updateFolder(now, shown, { auth: editing as never }) });
      setMsg({ text: `Saved for ${shown ? `the folder "${shown}"` : "the collection"}.` });
      onChanged();
    } catch (err) {
      setMsg({ text: String(err), bad: true });
    }
  }

  return (
    <>
      <p className={error ? "error" : "hint"} role="status">
        {error ||
          (resolved === null
            ? "Looking up what this request inherits…"
            : resolved.from === ""
              ? "Neither the folders above this request nor the collection set any auth, so none is sent."
              : `Uses ${authLabel(resolved.auth).toLowerCase()} from ${resolved.from}.`)}
      </p>
      {root === null ? (
        <p className="hint">Save this request in a collection to set the auth its folders and the collection share.</p>
      ) : (
        <details className="inherit">
          <summary>Change the auth for the collection or a folder</summary>
          <div className="bar">
            <select aria-label="Set auth for" value={shown} onChange={(e) => setLevel(e.target.value)}>
              {levels.map((l) => (
                <option key={l} value={l}>
                  {l === "" ? `The collection (${folderName(root)})` : `Folder ${l}`}
                </option>
              ))}
            </select>
          </div>
          {editing !== null && (
            <>
              <AuthEditor
                auth={editing}
                onChange={setEditing}
                vars={vars}
                onToken={onToken}
                inheritable={shown !== ""}
                savedIn={shown ? "this folder's folder.json" : "the collection's folder.json"}
              />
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
      )}
    </>
  );
}
