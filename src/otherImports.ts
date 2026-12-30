// HAR (what a browser's network tab saves) and Insomnia exports (the v4 JSON and the v5 YAML) as collections.
import { parse } from "yaml";
import type { Auth } from "./Auth";
import { fileSafe, formLines, type Imported } from "./postman.ts";

type J = Record<string, unknown>;
type Collection = Extract<Imported, { kind: "collection" }>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): J => (isObj(v) ? v : {});
const list = (v: unknown): J[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ");

/** The collection read from `source`, or null when the file is neither (so another importer can try it). */
export function parseOtherImport(source: string): Collection | null {
  let doc: unknown;
  try {
    doc = parse(source); // JSON is YAML too
  } catch {
    return null;
  }
  if (!isObj(doc)) return null;
  if (Array.isArray(obj(doc.log).entries)) return fromHar(list(obj(doc.log).entries));
  if (doc._type === "export" && Array.isArray(doc.resources)) return fromInsomnia4(list(doc.resources));
  if (str(doc.type).startsWith("collection.insomnia.rest/")) return fromInsomnia5(doc);
  return null;
}

/** Collects requests, giving two with one name in one folder different file names. */
function collector() {
  const used = new Set<string>();
  const requests: Collection["requests"] = [];
  const add = (folder: string, wanted: string, file: J) => {
    const base = fileSafe(wanted);
    let leaf = base;
    for (let n = 2; used.has(`${folder}/${leaf}`.toLowerCase()); n++) leaf = `${base} (${n})`;
    used.add(`${folder}/${leaf}`.toLowerCase());
    requests.push({ path: folder ? `${folder}/${leaf}` : leaf, file: { auth: { type: "none" }, preScript: "", testScript: "", examples: [], ...file } as never });
  };
  return { requests, add };
}

const headerText = (headers: J[]) =>
  headers
    .filter((h) => str(h.name))
    .map((h) => `${h.disabled === true ? "// " : ""}${str(h.name)}: ${oneLine(str(h.value))}`)
    .join("\n");

/** A body from a media type, its text, or its form fields (the shape HAR and Insomnia share). */
function bodyOf(mime: string, text: string, params: J[], notes: Map<string, number>): { bodyType: string; body: string } {
  const form = mime.startsWith("multipart/") ? "formdata" : mime.startsWith("application/x-www-form-urlencoded") ? "urlencoded" : "";
  if (form && params.length) {
    const fields = params.map((p) => ({ key: str(p.name), value: str(p.value), disabled: p.disabled, ...(str(p.fileName) ? { type: "file", src: str(p.fileName) } : {}) }));
    return { bodyType: form, body: formLines(fields, form, notes).join("\n") };
  }
  if (!text) return { bodyType: "none", body: "" };
  if (form === "urlencoded") return { bodyType: form, body: [...new URLSearchParams(text)].map(([k, v]) => `${k}: ${oneLine(v)}`).join("\n") };
  const bodyType = mime.includes("json") ? "json" : mime.includes("xml") ? "xml" : mime.includes("html") ? "html" : mime.includes("javascript") ? "javascript" : "text";
  return { bodyType, body: text };
}

/** Headers the client writes itself, or that belonged to that one connection. */
const HAR_SKIP = /^(:.*|host|content-length|connection|accept-encoding)$/i;

function fromHar(entries: J[]): Collection {
  const { requests, add } = collector();
  const notes = new Map<string, number>();
  const parsed = entries.map((e) => obj(e.request)).filter((r) => /^https?:/i.test(str(r.url)));
  const hostOf = (url: string) => url.split("/")[2] ?? "";
  const manyHosts = new Set(parsed.map((r) => hostOf(str(r.url)))).size > 1;
  for (const r of parsed) {
    const url = str(r.url);
    const method = str(r.method).toUpperCase() || "GET";
    const post = obj(r.postData);
    const path = url.split(/[?#]/)[0].split("/").slice(3).join("/");
    add(manyHosts ? fileSafe(hostOf(url)) : "", `${method} ${path || "root"}`.replace(/\//g, " "), {
      method,
      url,
      headers: headerText(list(r.headers).filter((h) => !HAR_SKIP.test(str(h.name)))),
      ...bodyOf(str(post.mimeType), str(post.text), list(post.params), notes),
    });
  }
  const out = ["A HAR file records real traffic: check the requests for cookies, tokens and passwords before you share or commit them."];
  if (entries.length > parsed.length) out.push(`${entries.length - parsed.length} entries that aren't HTTP requests were skipped.`);
  for (const [what, n] of notes) out.push(`${n} form field(s) ${what}.`);
  return { kind: "collection", name: "HAR import", requests, env: null, notes: out };
}

/** Insomnia writes a variable as `{{ _.name }}`; here it is `{{name}}`. */
const vars = (s: string) => s.replace(/\{\{\s*(?:_\.)?([\w.-]+)\s*\}\}/g, "{{$1}}");

function insomniaRequest(r: J, unsupported: Set<string>, notes: Map<string, number>): J {
  const a = obj(r.authentication);
  const type = a.disabled === true ? "" : str(a.type);
  const s = (k: string) => vars(str(a[k]));
  let auth: Auth = { type: "none" };
  if (type === "bearer") auth = { type: "bearer", token: s("token") };
  else if (type === "basic" || type === "digest") auth = { type, username: s("username"), password: s("password") };
  else if (type === "ntlm") auth = { type, username: s("username"), password: s("password"), domain: "", workstation: "" };
  else if (type === "apikey") auth = { type: "apiKey", key: s("key"), value: s("value"), in: a.addTo === "queryParams" ? "query" : "header" };
  else if (type && type !== "none") unsupported.add(type);

  const query = list(r.parameters)
    .filter((p) => p.disabled !== true && str(p.name))
    .map((p) => `${str(p.name)}=${str(p.value)}`)
    .join("&");
  const url = str(r.url);
  const body = obj(r.body);
  return {
    method: str(r.method).toUpperCase() || "GET",
    url: vars(query ? `${url}${url.includes("?") ? "&" : "?"}${query}` : url),
    headers: vars(headerText(list(r.headers))),
    ...((b) => ({ bodyType: b.bodyType, body: vars(b.body) }))(bodyOf(str(body.mimeType), str(body.text), list(body.params), notes)),
    auth,
  };
}

function finish(name: string, requests: Collection["requests"], env: J, unsupported: Set<string>, formNotes: Map<string, number>): Collection {
  const variables = Object.entries(env)
    .map(([k, v]) => `${k}: ${oneLine(vars(typeof v === "object" ? JSON.stringify(v) : str(v)))}`)
    .join("\n");
  const notes: string[] = [];
  if (unsupported.size) notes.push(`These auth types aren't supported yet, so their requests have no auth: ${[...unsupported].join(", ")}.`);
  notes.push("Scripts and sub-environments from Insomnia are not imported.");
  for (const [what, n] of formNotes) notes.push(`${n} form field(s) ${what}.`);
  return { kind: "collection", name, requests, ...(variables ? { folders: [{ path: "", variables }] } : {}), env: null, notes };
}

function fromInsomnia4(resources: J[]): Collection {
  const { requests, add } = collector();
  const unsupported = new Set<string>();
  const notes = new Map<string, number>();
  const byId = new Map(resources.map((r) => [str(r._id), r]));
  const folderOf = (r: J) => {
    const parts: string[] = [];
    const seen = new Set<J>();
    for (let p = byId.get(str(r.parentId)); p && p._type === "request_group" && !seen.has(p); p = byId.get(str(p.parentId))) {
      seen.add(p);
      parts.unshift(fileSafe(str(p.name)));
    }
    return parts.join("/");
  };
  for (const r of resources) if (r._type === "request") add(folderOf(r), str(r.name) || "Untitled request", insomniaRequest(r, unsupported, notes));
  const workspace = resources.find((r) => r._type === "workspace");
  const env = resources.find((r) => r._type === "environment" && r.parentId === workspace?._id);
  return finish(str(workspace?.name) || "Insomnia import", requests, obj(env?.data), unsupported, notes);
}

function fromInsomnia5(doc: J): Collection {
  const { requests, add } = collector();
  const unsupported = new Set<string>();
  const notes = new Map<string, number>();
  const walk = (items: J[], folder: string) => {
    for (const item of items) {
      if (Array.isArray(item.children)) {
        const sub = fileSafe(str(item.name) || "Untitled folder");
        walk(list(item.children), folder ? `${folder}/${sub}` : sub);
      } else if (str(item.method)) add(folder, str(item.name) || "Untitled request", insomniaRequest(item, unsupported, notes));
    }
  };
  walk(list(doc.collection), "");
  return finish(str(doc.name) || "Insomnia import", requests, obj(obj(doc.environments).data), unsupported, notes);
}
