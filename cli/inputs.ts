import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseDataFile, type DataRow } from "../src/data.ts";
import { isDotenvFile, parseDotenv } from "../src/dotenv.ts";
import { folderText } from "../src/inherit.ts";
import { parsePostman, type Imported } from "../src/postman.ts";
import { isV3File, parseCollectionFolder } from "../src/postmanV3.ts";
import { UsageError } from "./errors.ts";

const EXT = ".req.json";

export type Source = {
  label: string;
  /** Request names in run order. */
  names: string[];
  load: (name: string) => Promise<unknown>;
  /** The text of a folder's `folder.json` (`""` is the collection itself), or `""` when it has none: what requests that inherit their auth read. */
  loadFolder: (folder: string) => Promise<string>;
  /** The collection's own variables, as environment text (a Postman collection has some; a folder doesn't). */
  vars: string;
  /** Things in a Postman file that can't be imported yet. */
  notes: string[];
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Same order as `list_requests` in src-tauri/src/collections.rs: a folder's own files first, then its subfolders. */
function walk(dir: string, prefix: string, names: string[]) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => compare(a.name.toLowerCase(), b.name.toLowerCase()));
  const folders: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    if (e.isDirectory()) folders.push(e.name);
    else if (e.name.endsWith(EXT)) names.push(prefix + e.name.slice(0, -EXT.length));
  }
  for (const f of folders) walk(join(dir, f), `${prefix}${f}/`, names);
}

const read = (path: string, what: string) => {
  try {
    return readFileSync(path, "utf8").replace(/^﻿/, "");
  } catch (e) {
    throw new UsageError(`Can't read the ${what} "${path}": ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** Every file under `dir`, as paths from it with `/`. Unlike `walk` this goes into `.resources`, where a v3 collection keeps its definitions. */
function allFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    if (e.isDirectory()) out.push(...allFiles(join(dir, e.name), `${prefix}${e.name}/`));
    else out.push(prefix + e.name);
  }
  return out;
}

const fromImported = (imported: Extract<Imported, { kind: "collection" }>): Source => {
  const files = new Map(imported.requests.map((r) => [r.path, r.file]));
  const folders = new Map((imported.folders ?? []).map((f) => [f.path, folderText({ ...(f.auth ? { auth: f.auth as never } : {}), ...(f.variables ? { variables: f.variables } : {}), ...(f.preScript ? { preScript: f.preScript } : {}), ...(f.testScript ? { testScript: f.testScript } : {}) })]));
  return {
    label: imported.name,
    names: [...files.keys()],
    load: async (name) => files.get(name),
    loadFolder: async (folder) => folders.get(folder) ?? "",
    vars: imported.env?.vars ?? "",
    notes: imported.notes,
  };
};

/** A folder's `folder.json` in a collection folder on disk: `""` when it has none (or the folder isn't there). */
function readFolderFile(root: string, folder: string): string {
  try {
    return readFileSync(join(root, ...folder.split("/").filter(Boolean), "folder.json"), "utf8").replace(/^﻿/, "");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || (e as NodeJS.ErrnoException).code === "ENOTDIR") return "";
    throw e;
  }
}

/** A collection folder (the app's own format), a Postman Collection v3 folder (YAML files) or a Postman collection file. */
export function openCollection(path: string): Source {
  let isDir: boolean;
  try {
    isDir = statSync(path).isDirectory();
  } catch {
    throw new UsageError(`Can't find "${path}".`);
  }
  if (isDir) {
    // A folder of YAML files in Postman's format (and none of this app's own `.req.json` files) is a v3 collection.
    const found = allFiles(path);
    if (found.some(isV3File) && !found.some((f) => f.endsWith(EXT))) {
      // Paths start with the folder's own name, which is the collection's when its definition gives none (Postman desktop's don't).
      const sources = found.filter((f) => /\.ya?ml$/i.test(f)).map((f) => ({ path: `${basename(resolve(path))}/${f}`, text: read(join(path, f), "collection file") }));
      let imps: Imported[];
      try {
        imps = parseCollectionFolder(sources);
      } catch (e) {
        throw new UsageError(`"${path}" isn't a readable Postman Collection v3 folder: ${e instanceof Error ? e.message : String(e)}`);
      }
      const cols = imps.filter((i): i is Extract<Imported, { kind: "collection" }> => i.kind === "collection");
      if (!cols.length) throw new UsageError(`"${path}" has no collection in it.`);
      if (cols.length > 1) throw new UsageError(`"${path}" holds ${cols.length} collections (${cols.map((c) => c.name).join(", ")}). Pass the folder of one of them.`);
      return fromImported(cols[0]);
    }
    const names: string[] = [];
    walk(path, "", names);
    return {
      label: basename(resolve(path)),
      names,
      load: async (name) => JSON.parse(readFileSync(join(path, ...name.split("/")) + EXT, "utf8")),
      loadFolder: async (folder) => readFolderFile(path, folder),
      vars: "",
      notes: [],
    };
  }
  let imported;
  try {
    imported = parsePostman(read(path, "collection"));
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`"${path}" isn't a collection folder or a Postman collection: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (imported.kind !== "collection") throw new UsageError(`"${path}" is a Postman environment, not a collection. Pass it with -e.`);
  return fromImported(imported);
}

/** Environment text: `key: value` lines, a Postman environment file (.json or .environment.yaml), or a `.env` file. */
export function readEnvironment(path: string): string {
  const text = read(path, "environment file");
  if (isDotenvFile(path)) return parseDotenv(text).vars;
  if (/\.ya?ml$/i.test(path)) {
    // A Postman v3 environment has a `values` list; any other YAML is taken as `key: value` lines, as before.
    try {
      const env = parseCollectionFolder([{ path: "x.environment.yaml", text }]).find((i) => i.kind === "environment");
      if (env?.kind === "environment" && env.env.vars) return env.env.vars;
    } catch {
      // not a Postman environment
    }
    return text;
  }
  if (!/\.json$/i.test(path)) return text;
  let imported;
  try {
    imported = parsePostman(text);
  } catch (e) {
    throw new UsageError(`"${path}" isn't a Postman environment: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (imported.kind !== "environment") throw new UsageError(`"${path}" is a collection, not an environment.`);
  return imported.env.vars;
}

export function readData(path: string): DataRow[] {
  const text = read(path, "data file");
  try {
    return parseDataFile(basename(path), text);
  } catch (e) {
    throw new UsageError(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
