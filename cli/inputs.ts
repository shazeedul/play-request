import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseDataFile, type DataRow } from "../src/data.ts";
import { parsePostman } from "../src/postman.ts";
import { UsageError } from "./errors.ts";

const EXT = ".req.json";

export type Source = {
  label: string;
  /** Request names in run order. */
  names: string[];
  load: (name: string) => Promise<unknown>;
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

/** A collection folder (the app's own format) or a Postman collection file. */
export function openCollection(path: string): Source {
  let isDir: boolean;
  try {
    isDir = statSync(path).isDirectory();
  } catch {
    throw new UsageError(`Can't find "${path}".`);
  }
  if (isDir) {
    const names: string[] = [];
    walk(path, "", names);
    return {
      label: basename(resolve(path)),
      names,
      load: async (name) => JSON.parse(readFileSync(join(path, ...name.split("/")) + EXT, "utf8")),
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
  const files = new Map(imported.requests.map((r) => [r.path, r.file]));
  return { label: imported.name, names: [...files.keys()], load: async (name) => files.get(name), vars: imported.env?.vars ?? "", notes: imported.notes };
}

/** Environment text: `key: value` lines, or a Postman environment file (.json). */
export function readEnvironment(path: string): string {
  const text = read(path, "environment file");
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
