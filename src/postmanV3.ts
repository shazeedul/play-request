import { parse as parseYaml } from "yaml";
import type { Example } from "./examples.ts";
import {
  bump, emptyVarsNote, convertAuth, fileSafe, fillPathVars, formLines, pathVarsOf, isObj, list, oneLine, ownScripts, scriptsNote, uniqueName,
  orderNote, text, varLines,
  type Imported, type RequestFile,
} from "./postman.ts";
import type { RequestSettings } from "./settings.ts";

// Postman Collection v3 (schema 3.0.0): a collection is a folder of YAML files, made for Git. This reads one.
//
//   <collection>/.resources/definition.yaml     $kind: collection   name, description, variables, auth, scripts
//   <collection>/<folder>/.resources/definition.yaml   a folder, the same $kind, with `order`
//   <collection>/<folder>/<name>.request.yaml   $kind: http-request   method, url, headers, body, auth, scripts, settings ...
//   <something>.environment.yaml                name, values: [{key, value, enabled}]
//
// Written from Postman's published JSON Schema for 3.0.0 and from a real export (see src/postmanV3.test.ts, whose files
// copy that export's shape). A key the schema allows but this app has no place for is counted in the import notes.

export type SourceFile = { path: string; text: string };

type J = Record<string, unknown>;

const REQUEST = /\.request\.ya?ml$/i;
const ENVIRONMENT = /\.(environment|globals)\.ya?ml$/i;
const DEFINITION = /(^|\/)\.resources\/definition\.ya?ml$/i;
const EXAMPLE = /^(.*)\/([^/]+)\.resources\/examples\/[^/]+\.ya?ml$/i;

/** Whether a path is one of the files of a v3 collection (so a folder can be recognised without reading it all). */
export const isV3File = (path: string) => REQUEST.test(path) || DEFINITION.test(path.replace(/\\/g, "/"));

const parent = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
/** Whether directory `d` is inside `c` (or is `c`). */
const inside = (d: string, c: string) => c === "" || d === c || d.startsWith(c + "/");

/** Sparse `order` numbers first (1000, 2000...), then by name. Items without one come last. */
const byOrder = (a: { order: number; name: string }, b: { order: number; name: string }) =>
  a.order - b.order || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
const orderOf = (doc: J | undefined) => (typeof doc?.order === "number" && Number.isFinite(doc.order) ? doc.order : Infinity);

/** Variables as `key: value` lines: a map (what Postman writes), or a list of `{key, value, disabled, secret}`. */
function variableLines(v: unknown): string {
  if (Array.isArray(v)) {
    // A secret's value isn't in the file (it is kept in a vault), so there is nothing to import for it.
    return varLines(v.filter((x) => !(isObj(x) && x.secret === true)));
  }
  if (!isObj(v)) return "";
  return Object.entries(v)
    .filter(([k]) => k.trim())
    .map(([k, value]) => `${k}: ${oneLine(text(value))}`)
    .join("\n");
}

/** v3 auth is `{type, credentials: [{key, value}]}`; the importer for v2.1 files reads `{type, [type]: [{key, value}]}`. */
/** A folder or the collection writes its auth as a list; the first one is it. */
const oneAuth = (a: unknown) => (Array.isArray(a) ? a.find(isObj) : a);

/** Fields as Postman writes them: a `name: value` map when that says it all, else a list of `{key, value, …}`. */
const pairs = (v: unknown): unknown[] => (isObj(v) ? Object.entries(v).map(([key, value]) => ({ key, value })) : list(v));

function pmAuth(a: unknown): unknown {
  if (!isObj(a)) return undefined;
  const type = text(a.type);
  const { type: _t, id: _i, name: _n, description: _d, credentials, ...rest } = a;
  return { type, [type]: credentials ?? rest };
}

function headerLines(h: unknown): string[] {
  if (isObj(h)) return Object.entries(h).filter(([k]) => k.trim()).map(([k, v]) => `${k}: ${oneLine(text(v))}`); // a map, as Postman writes it
  return list(h)
    .filter(isObj)
    .filter((x) => text(x.key))
    .map((x) => {
      const line = `${text(x.key)}: ${oneLine(text(x.value))}`;
      return x.disabled === true ? `// ${line}` : line;
    });
}

/** What parsing one folder of files found, to summarise in notes. */
type Counts = {
  unsupportedAuth: Map<string, number>;
  authNotes: Set<string>;
  unsupportedBody: Map<string, number>;
  formNotes: Map<string, number>;
  otherKinds: Map<string, number>;
  files: number;
  scripts: number;
  scriptedFolders: number;
  examples: number;
  disabledQuery: number;
};
const NO_FILE = "file without a path";

/** The URL with its query string rebuilt from `queryParams` (disabled ones left out) and its path variables filled in. */
function urlOf(d: J, counts: Counts, fill = true): string {
  let url = text(d.url).trim();
  const params = pairs(d.queryParams).filter(isObj).filter((p) => text(p.key));
  if (params.length) {
    const enabled = params.filter((p) => p.disabled !== true);
    counts.disabledQuery += params.length - enabled.length;
    const path = url.split("#")[0].split("?")[0];
    url = path + (enabled.length ? "?" + enabled.map((p) => `${text(p.key)}=${text(p.value)}`).join("&") : "");
  }
  return fill ? fillPathVars(url, pairs(d.pathVariables)) : url;
}

const RAW = new Set(["json", "text", "xml", "html", "javascript"]);

function bodyOf(b: unknown, counts: Counts): { bodyType: string; body: string } {
  const none = { bodyType: "none", body: "" };
  if (!isObj(b)) return none;
  const type = text(b.type);
  if (RAW.has(type)) return text(b.content) ? { bodyType: type, body: text(b.content) } : none;
  if (type === "urlencoded" || type === "formdata") {
    const lines = formLines(pairs(b.content), type, counts.formNotes, () => counts.files++);
    return lines.length ? { bodyType: type, body: lines.join("\n") } : none;
  }
  if (type === "file") {
    const path = isObj(b.content) ? oneLine(text(b.content.src)).trim() : "";
    if (!path) {
      bump(counts.unsupportedBody, NO_FILE);
      return none;
    }
    counts.files++;
    return { bodyType: "binary", body: path };
  }
  if (type && type !== "none") bump(counts.unsupportedBody, type); // graphql
  return none;
}

/** The code of a request's scripts of one kind. Request-level types are `beforeRequest` and `afterResponse`; collections and folders write `http:beforeRequest`. */
function scriptCode(scripts: unknown, kind: "beforeRequest" | "afterResponse"): string {
  const code = list(scripts)
    .filter(isObj)
    .filter((s) => text(s.type).replace(/^http:/, "") === kind)
    .map((s) => text(s.code))
    .join("\n");
  return code.trim() ? code : "";
}
function settingsOf(s: unknown): Partial<RequestSettings> {
  if (!isObj(s)) return {};
  return {
    ...(typeof s.followRedirects === "boolean" ? { followRedirects: s.followRedirects } : {}),
    ...(typeof s.strictSSL === "boolean" ? { verifySsl: s.strictSSL } : {}),
  };
}

function exampleOf(e: unknown, counts: Counts): Example | null {
  if (!isObj(e) || !isObj(e.response)) return null;
  const req = isObj(e.request) ? e.request : {};
  const res = e.response;
  const body = bodyOf(req.body, { ...counts, unsupportedBody: new Map(), formNotes: new Map() }); // a body this app can't hold comes out empty here
  const headers = isObj(res.headers)
    ? Object.entries(res.headers).map(([k, v]) => [k, oneLine(text(v))] as [string, string])
    : list(res.headers).filter(isObj).filter((h) => text(h.key)).map((h) => [text(h.key), oneLine(text(h.value))] as [string, string]);
  return {
    name: text(e.name) || "Example",
    savedAt: "", // not recorded in the file
    request: { method: text(req.method).toUpperCase() || "GET", url: urlOf(req, counts), bodyType: body.bodyType, body: body.body },
    response: {
      status: Number(res.statusCode) > 0 ? Number(res.statusCode) : 200,
      statusText: text(res.statusText),
      headers,
      body: isObj(res.body) ? text(res.body.content) : text(res.body),
    },
  };
}

/**
 * Reads the files of a Collection v3 folder (every file under the folder you picked, paths relative to it or including it)
 * into collections and environments. A folder with several collections gives several. Files that aren't part of the format
 * are ignored; a file that can't be read is reported in the first collection's notes and skipped.
 */
export function parseCollectionFolder(input: SourceFile[]): Imported[] {
  const files = input.map((f) => ({ path: f.path.replace(/\\/g, "/").replace(/^\.\//, ""), text: f.text.replace(/^﻿/, "") }));
  const problems: string[] = [];
  const load = (f: SourceFile): J | null => {
    try {
      const v = parseYaml(f.text);
      if (isObj(v)) return v;
      problems.push(`${f.path}: not a YAML mapping, so it was skipped.`);
    } catch (e) {
      problems.push(`${f.path}: not valid YAML (${(e instanceof Error ? e.message : String(e)).split("\n")[0]}), so it was skipped.`);
    }
    return null;
  };

  // Group the files by directory.
  type Dir = { definition?: J; requests: SourceFile[] };
  const dirs = new Map<string, Dir>();
  const dirOf = (d: string) => dirs.get(d) ?? (dirs.set(d, { requests: [] }), dirs.get(d)!);
  const allDirs = new Set<string>();
  const examples = new Map<string, J[]>(); // "<dir>/<request file name without .request.yaml>" -> saved examples kept next to it
  const environments: Imported[] = [];
  let otherResources = 0;
  for (const f of files) {
    for (let d = parent(f.path); d !== ""; d = parent(d)) allDirs.add(d);
    const ex = EXAMPLE.exec(f.path);
    if (DEFINITION.test(f.path)) {
      const doc = load(f);
      if (doc) dirOf(parent(parent(f.path))).definition = doc;
    } else if (REQUEST.test(f.path)) {
      dirOf(parent(f.path)).requests.push(f);
    } else if (ENVIRONMENT.test(f.path)) {
      const doc = load(f);
      const vars = doc ? varLines(list(doc.values)) : "";
      if (doc && (vars || !/\.globals\./i.test(f.path))) {
        environments.push({ kind: "environment", env: { name: text(doc.name) || base(f.path).replace(ENVIRONMENT, ""), vars } });
      }
    } else if (ex) {
      const doc = load(f);
      const key = `${ex[1]}/${ex[2]}`;
      if (doc) examples.set(key, [...(examples.get(key) ?? []), doc]);
    } else if (/(^|\/)[^/]*\.resources\//i.test(f.path)) {
      otherResources++; // scripts and anything else kept beside a request: no documented shape to read
    }
  }

  // The collections: folders that have a definition and sit inside no other one. With none, the shallowest folders that hold requests.
  let roots = [...dirs].filter(([, v]) => v.definition && (v.definition.$kind === undefined || v.definition.$kind === "collection")).map(([d]) => d);
  if (!roots.length) roots = [...dirs].filter(([, v]) => v.requests.length).map(([d]) => d);
  roots = roots.filter((d) => !roots.some((c) => c !== d && inside(d, c)));
  roots.sort();

  const collections = roots.map((root, index): Extract<Imported, { kind: "collection" }> => {
    const rootDef = dirs.get(root)?.definition;
    const name = text(rootDef?.name) || base(root) || "Imported collection";
    const counts: Counts = {
      unsupportedAuth: new Map(), authNotes: new Set(), unsupportedBody: new Map(), formNotes: new Map(), otherKinds: new Map(),
      files: 0, scripts: 0, scriptedFolders: 0, examples: 0, disabledQuery: 0,
    };
    const requests: { path: string; file: RequestFile }[] = [];
    const folders: NonNullable<Extract<Imported, { kind: "collection" }>["folders"]> = [];
    const usedFolders = new Set<string>();
    const used = new Set<string>(); // lowercase "folder/name", since Windows ignores case

    const claim = (folder: string, wanted: string) => {
      const stem = fileSafe(wanted);
      let leaf = stem;
      for (let n = 2; used.has(`${folder}/${leaf}`.toLowerCase()); n++) leaf = `${stem} (${n})`;
      used.add(`${folder}/${leaf}`.toLowerCase());
      return leaf;
    };

    const walk = (dir: string, folder: string, inherited: unknown) => {
      const info = dirs.get(dir);
      const def = info?.definition;
      const scripts = ownScripts(scriptCode(def?.scripts, "beforeRequest"), scriptCode(def?.scripts, "afterResponse"));
      if (Object.keys(scripts).length) counts.scriptedFolders++;
      const folderAuth = oneAuth(def?.auth);
      const folderSets = isObj(folderAuth) && text(folderAuth.type) !== "inherit";
      const set = folderSets ? folderAuth : inherited;
      // What a folder (or the collection, folder "") sets is kept for it; requests that don't set their own say "inherit".
      // The collection always gets an entry: with no auth in the file it is "none", not whatever the folder it lands in has.
      if (folderSets) folders.push({ path: folder, auth: convertAuth(pmAuth(folderAuth), new Map(), new Set()), ...scripts });
      else if (dir === root) folders.push({ path: "", auth: { type: "none" }, ...scripts });
      else if (Object.keys(scripts).length) folders.push({ path: folder, ...scripts });

      // Requests and sub-folders in one order: Postman numbers them together, so a request can sit between two folders.
      const items: { order: number; name: string; run: () => void }[] = [];
      const importRequest = (f: SourceFile, doc: J, reqName: string) => {
        const kind = text(doc.$kind) || "http-request";
        if (kind !== "http-request") {
          bump(counts.otherKinds, kind);
          return;
        }
        const requestAuth = oneAuth(doc.auth);
        const explicit = isObj(requestAuth) && text(requestAuth.type) !== "inherit";
        const own = explicit ? requestAuth : set;
        // Converted for every request, so the notes count each one that ends up with an auth this app can't do.
        const converted = convertAuth(pmAuth(own), counts.unsupportedAuth, counts.authNotes);
        const { preScript = "", testScript = "" } = ownScripts(scriptCode(doc.scripts, "beforeRequest"), scriptCode(doc.scripts, "afterResponse"));
        if (preScript || testScript) counts.scripts++;
        const body = bodyOf(doc.body, counts);
        const saved = [...list(doc.examples), ...(examples.get(f.path.replace(REQUEST, "")) ?? [])].map((e) => exampleOf(e, counts)).filter((e): e is Example => e !== null);
        counts.examples += saved.length;
        const settings = settingsOf(doc.settings);
        const leaf = claim(folder, reqName);
        requests.push({
          path: folder ? `${folder}/${leaf}` : leaf,
          file: {
            method: text(doc.method).toUpperCase() || "GET",
            url: urlOf(doc, counts, false),
            ...pathVarsOf(pairs(doc.pathVariables)),
            headers: headerLines(doc.headers).join("\n"),
            bodyType: body.bodyType,
            body: body.body,
            auth: explicit ? converted : { type: "inherit" },
            ...(Object.keys(settings).length ? { settings } : {}),
            preScript,
            testScript,
            examples: saved,
          },
        });
      };
      for (const f of info?.requests ?? []) {
        const doc = load(f);
        if (!doc) continue;
        const name = text(doc.name) || base(f.path).replace(REQUEST, "");
        items.push({ order: orderOf(doc), name, run: () => importRequest(f, doc, name) });
      }
      for (const d of allDirs) {
        if (d === dir || parent(d) !== dir || base(d).startsWith(".") || /\.resources$/i.test(base(d)) || !inside(d, root)) continue;
        const sub = uniqueName(usedFolders, folder, fileSafe(text(dirs.get(d)?.definition?.name) || base(d)));
        items.push({ order: orderOf(dirs.get(d)?.definition), name: sub, run: () => walk(d, folder ? `${folder}/${sub}` : sub, set) });
      }
      items.sort(byOrder).forEach((item) => item.run());
    };
    walk(root, "", undefined);

    // Files that couldn't be read are reported once, with the last collection (all of them have been walked by then).
    const notes: string[] = index === roots.length - 1 ? [...problems] : [];
    const scripted = scriptsNote(counts.scripts, counts.scriptedFolders);
    if (scripted) notes.push(scripted);
    for (const [type, n] of counts.unsupportedAuth) notes.push(`${n} request(s) use "${type}" auth, which is not supported yet, so they have no auth.`);
    notes.push(...counts.authNotes);
    if (counts.examples) notes.push(`${counts.examples} saved example(s) were imported with their requests (Examples tab).`);
    for (const [mode, n] of counts.unsupportedBody) {
      notes.push(mode === NO_FILE ? `${n} request(s) have a binary body with no file chosen, so the body was left empty.` : `${n} request(s) have a "${mode}" body, which is not supported yet, so the body was left empty.`);
    }
    if (counts.files) notes.push(`${counts.files} file(s) in request bodies are referenced by the path they had in Postman. Check that each is at that path on this computer.`);
    for (const [what, n] of counts.formNotes) notes.push(`${n} form field(s) ${what}.`);
    for (const [kind, n] of counts.otherKinds) notes.push(`${n} request(s) of kind "${kind}" were not imported; only HTTP requests are supported yet.`);
    if (counts.disabledQuery) notes.push(`${counts.disabledQuery} disabled query parameter(s) were left out of the URLs.`);
    const empty = emptyVarsNote(variableLines(rootDef?.variables));
    if (empty) notes.push(empty);
    const order = orderNote(requests.map((r) => r.path));
    if (order) notes.push(order);
    if (index === 0 && otherResources) notes.push(`${otherResources} file(s) kept beside requests (scripts and other resources) were not imported.`);

    // The collection's own variables are a scope of their own, kept with the collection (its folder.json).
    const vars = variableLines(rootDef?.variables);
    const own = folders.find((f) => f.path === "");
    if (vars && own) own.variables = vars;
    return { kind: "collection", name, requests, folders, env: null, notes };
  });

  if (!collections.length && !environments.length) {
    throw new Error(problems[0] ?? "no Postman collection (*.request.yaml or .resources/definition.yaml) or environment (*.environment.yaml) files were found in it");
  }
  // Nothing came out of it, and files were skipped: that is the story to tell, not an empty collection.
  if (!environments.length && collections.every((c) => !c.requests.length) && problems.length) throw new Error(problems.join(" "));
  return [...collections, ...environments];
}
