import { useRef, useState } from "react";
import { host } from "./host";
import { parseBundle } from "./bundle";
import { fileSafe, parsePostman } from "./postman";
import type { Env } from "./Environments";

type Props = {
  /** Collection folder that imported requests are saved into, or null when none is open. */
  root: string | null;
  rootLabel: string;
  addEnvs: (envs: Env[]) => void;
  /** Called after files were written, so the sidebar re-reads its folders. */
  onImported: () => void;
};

/** Imports Postman collection (v2.0/v2.1) and environment JSON files. */
export function ImportButton({ root, rootLabel, addEnvs, onImported }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);

  async function importFiles(files: File[]) {
    setBusy(true);
    const out: string[] = [];
    const envs: Env[] = [];
    for (const file of files) {
      try {
        const source = await file.text();
        const imp = parseBundle(source) ?? parsePostman(source); // a collection exported from this app, or a Postman file
        if (imp.kind === "environment") {
          envs.push(imp.env);
          out.push(`Added environment "${imp.env.name}".`);
          continue;
        }
        if (!root) {
          out.push(`${file.name}: ${host.platform.web ? "add a collection" : "open a collection folder"} first; imported requests are saved into it.`);
          continue;
        }
        // Each import gets its own subfolder; re-importing makes "Name (2)" rather than overwriting anything.
        const existing = (await host.listRequests(root)).map((n) => n.toLowerCase());
        const base = fileSafe(imp.name);
        let top = base;
        for (let n = 2; existing.some((e) => e.startsWith(top.toLowerCase() + "/")); n++) top = `${base} (${n})`;

        let saved = 0;
        let firstError = "";
        for (const { path, file: content } of imp.requests) {
          try {
            await host.saveRequest({ root, old: null, name: `${top}/${path}`, content: JSON.stringify(content, null, 2) + "\n" });
            saved++;
          } catch (err) {
            firstError ||= String(err);
          }
        }
        out.push(`Imported "${imp.name}": ${saved} of ${imp.requests.length} requests into ${top}/ in ${rootLabel}.`);
        if (firstError) out.push(`Some requests could not be saved. First error: ${firstError}`);
        out.push(...imp.notes);
        if (imp.env) {
          envs.push(imp.env);
          out.push(`Added environment "${imp.env.name}" from the collection's variables.`);
        }
      } catch (err) {
        out.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (envs.length) addEnvs(envs);
    onImported();
    setLines(out);
    setBusy(false);
  }

  return (
    <>
      <button type="button" disabled={busy} title="Postman collections and environments, or a collection exported from this app" onClick={() => input.current?.click()}>
        {busy ? "Importing…" : "Import Postman file"}
      </button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        multiple
        hidden
        aria-label="Postman file"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ""; // so picking the same file again still fires
          if (files.length) importFiles(files);
        }}
      />
      {lines.length > 0 && (
        <div className="notes" role="status">
          <button type="button" aria-label="Dismiss import summary" onClick={() => setLines([])}>
            ×
          </button>
          <ul>
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
