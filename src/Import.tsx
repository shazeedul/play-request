import { useRef, useState } from "react";
import { host } from "./host";
import { parseBundle } from "./bundle";
import { folderText } from "./inherit";
import { dotenvName, isDotenvFile, parseDotenv } from "./dotenv";
import { fileSafe, parsePostman, type Imported } from "./postman";
import { parseOpenApi } from "./openapi";
import { parseOtherImport } from "./otherImports";
import { parseCollectionFolder, type SourceFile } from "./postmanV3";
import type { Env } from "./Environments";

type Props = {
  /** Collection folder that imported requests are saved into, or null when none is open. */
  root: string | null;
  rootLabel: string;
  addEnvs: (envs: Env[]) => void;
  /** Called after files were written, so the sidebar re-reads its folders. */
  onImported: () => void;
};

const YAML = /\.ya?ml$/i;
// A folder picked for import can hold anything; these are never part of a collection.
const SKIP = /(^|\/)(node_modules|\.git)\//;

/**
 * Imports Postman files: collections (v2.0/v2.1 JSON) and environments, a Collection v3 folder (YAML files), `.env` files,
 * and collections exported from this app. The same code on the desktop and in the browser.
 */
export function ImportButton({ root, rootLabel, addEnvs, onImported }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);

  /** Saves what was read: environments are handed back, a collection's requests are written into the open collection. */
  async function apply(imps: Imported[], label: string, out: string[], envs: Env[]) {
    for (const imp of imps) {
      if (imp.kind === "environment") {
        envs.push(imp.env);
        out.push(`Added environment "${imp.env.name}".`);
        continue;
      }
      if (!root) {
        out.push(`${label}: ${host.platform.engine ? "open a collection folder" : "add a collection"} first; imported requests are saved into it.`);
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
      // What the collection's folders share with their requests (auth, variables); the collection itself becomes the `top` folder.
      let folderError = "";
      for (const { path, auth, variables, preScript, testScript } of imp.folders ?? []) {
        try {
          await host.saveFolder({ root, folder: path ? `${top}/${path}` : top, content: folderText({ ...(auth ? { auth: auth as never } : {}), ...(variables ? { variables } : {}), ...(preScript ? { preScript } : {}), ...(testScript ? { testScript } : {}) }) });
        } catch (err) {
          folderError ||= String(err);
        }
      }
      const variables = (imp.folders ?? []).find((f) => f.path === "")?.variables;
      out.push(`Imported "${imp.name}": ${saved} of ${imp.requests.length} requests into ${top}/ in ${rootLabel}.`);
      if (firstError) out.push(`Some requests could not be saved. First error: ${firstError}`);
      if (folderError) out.push(`What the folders share (auth, variables) could not all be saved. First error: ${folderError}`);
      else if (variables) {
        out.push(`The collection's ${variables.split("\n").length} variable(s) were kept with it, as the variables of ${top}/ (Collection variables, above the tabs).`);
      }
      out.push(...imp.notes);
      for (const env of [imp.env, ...(imp.moreEnvs ?? [])]) {
        if (!env) continue;
        envs.push(env);
        out.push(`Added environment "${env.name}" with the collection's variables for it.`);
      }
    }
  }

  async function run(work: (out: string[], envs: Env[]) => Promise<void>) {
    setBusy(true);
    const out: string[] = [];
    const envs: Env[] = [];
    try {
      await work(out, envs);
    } catch (err) {
      out.push(err instanceof Error ? err.message : String(err));
    }
    if (envs.length) addEnvs(envs);
    onImported();
    setLines(out);
    setBusy(false);
  }

  const importFiles = (files: File[]) =>
    run(async (out, envs) => {
      for (const file of files) {
        try {
          const source = await file.text();
          if (isDotenvFile(file.name)) {
            const { vars, skipped } = parseDotenv(source);
            envs.push({ name: dotenvName(file.name), vars });
            out.push(`Added environment "${dotenvName(file.name)}" with ${vars ? vars.split("\n").length : 0} variable(s) from ${file.name}.`);
            if (skipped) out.push(`${skipped} line(s) of ${file.name} weren't KEY=value, so they were skipped.`);
          } else {
            const other = parseOpenApi(source) ?? parseOtherImport(source); // OpenAPI, HAR or Insomnia
            if (other) await apply([other], file.name, out, envs);
            else if (YAML.test(file.name)) await apply(parseCollectionFolder([{ path: file.name, text: source }]), file.name, out, envs);
            else await apply([parseBundle(source) ?? parsePostman(source)], file.name, out, envs); // a collection exported from this app, or a Postman file
          }
        } catch (err) {
          out.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    });

  // A Collection v3 is a folder of YAML files: read them all, with their paths, and let the importer find the collections.
  const importFolder = (files: File[]) =>
    run(async (out, envs) => {
      const wanted = files.filter((f) => YAML.test(f.name) && !SKIP.test(relative(f)));
      if (!wanted.length) {
        out.push("That folder has no YAML files. A Postman Collection v3 folder holds *.request.yaml files and a .resources/definition.yaml.");
        return;
      }
      const sources: SourceFile[] = await Promise.all(wanted.map(async (f) => ({ path: relative(f), text: await f.text() })));
      const name = relative(wanted[0]).split("/")[0] || "folder";
      await apply(parseCollectionFolder(sources), name, out, envs);
    });

  return (
    <>
      <button
        type="button"
        disabled={busy}
        title="Postman collections and environments (.json), an OpenAPI 3 description, a HAR or Insomnia export, a .env file, or a collection exported from this app"
        onClick={() => input.current?.click()}
      >
        {busy ? "Importing…" : "Import file"}
      </button>
      <input
        ref={input}
        type="file"
        accept=".json,.har,.env,.yaml,.yml,application/json"
        multiple
        hidden
        aria-label="File to import"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ""; // so picking the same file again still fires
          if (files.length) importFiles(files);
        }}
      />
      <button type="button" disabled={busy} title="A Postman Collection v3 folder (YAML files, as Postman keeps them in Git)" onClick={() => folder.current?.click()}>
        Import folder
      </button>
      <input
        ref={folder}
        type="file"
        hidden
        aria-label="Folder to import"
        {...({ webkitdirectory: "" } as object)}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) importFolder(files);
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

/** A picked folder's file with its path from the folder you picked (the folder's own name first), `/` separated. */
const relative = (f: File) => (f.webkitRelativePath || f.name).replace(/\\/g, "/");
