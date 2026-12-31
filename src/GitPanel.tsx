import { useCallback, useEffect, useState } from "react";
import { host } from "./host";
import { foldersAbove } from "./inherit";
import { secretsIn } from "./secrets";

/** What is committed or about to be: every file of the collection that looks as if it holds a secret. */
async function secretsOf(root: string): Promise<string[]> {
  const names = await host.listRequests(root);
  const files = await Promise.all(names.map(async (n) => [n, await host.loadRequest(root, n)] as const));
  const folders = [...new Set(names.flatMap((n) => foldersAbove(n)))];
  const settings = await Promise.all(folders.map(async (f) => [f ? `${f}/folder.json` : "folder.json", await host.loadFolder(root, f)] as const));
  return [...files, ...settings].flatMap(([name, text]) => {
    const found = secretsIn(text);
    return found.length ? [`${name}: ${found.join(", ")}`] : [];
  });
}

/** `git status` of a collection folder, and a commit of its changes. Secrets typed into its files are pointed out first. */
export function GitPanel({ root, visible, label, onClose }: { root: string; visible: boolean; label: string; onClose: () => void }) {
  const [status, setStatus] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [secrets, setSecrets] = useState<string[]>([]);
  const [anyway, setAnyway] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await host.gitStatus(root);
      setSecrets(await secretsOf(root));
      setStatus(next); // after the secrets, so Commit is never offered without their warning
      setAnyway(false);
    } catch (err) {
      setStatus(null);
      setNote({ text: String(err), bad: true });
    }
  }, [root]);
  // Read again each time the panel is shown: requests may have been saved while it was behind them. The commit message stays.
  useEffect(() => {
    if (!visible) return;
    setStatus(null);
    void refresh();
  }, [visible, refresh]);

  const [branch = "", ...changes] = (status ?? "").split("\n").filter(Boolean);

  async function commit() {
    try {
      const said = await host.gitCommit(root, message);
      setMessage("");
      setNote({ text: said.split("\n")[0] || "Committed." });
      await refresh();
    } catch (err) {
      setNote({ text: String(err), bad: true });
    }
  }

  return (
    <section className="runner" aria-label="Git">
      <div className="bar">
        <h2>Git: {label}</h2>
        <button type="button" onClick={onClose}>
          Back to the editor
        </button>
        <button type="button" onClick={refresh}>
          Refresh
        </button>
      </div>
      {status !== null && (
        <>
          <p className="hint">{branch.replace(/^## /, "Branch: ")}</p>
          {changes.length === 0 ? (
            <p>Nothing to commit in this collection.</p>
          ) : (
            <pre aria-label="Changed files">{changes.join("\n")}</pre>
          )}
          {secrets.length > 0 && (
            <div className="error" role="alert">
              <p>These files look as if they hold secrets. A value kept in an environment and written as {"{{name}}"} stays out of the repository.</p>
              <ul>
                {secrets.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
              <label>
                <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} /> Commit them anyway
              </label>
            </div>
          )}
          {changes.length > 0 && (
            <div className="bar">
              <input aria-label="Commit message" placeholder="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} />
              <button type="button" onClick={commit} disabled={!message.trim() || (secrets.length > 0 && !anyway)}>
                Commit
              </button>
            </div>
          )}
        </>
      )}
      {note && (
        <p className={note.bad ? "error" : "hint"} role="status">
          {note.text}
        </p>
      )}
    </section>
  );
}
