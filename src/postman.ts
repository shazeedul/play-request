import type { Auth } from "./Auth";
import { DEFAULT_REDIRECT } from "./oauth.ts";
import type { Example } from "./examples.ts";
import type { RequestSettings } from "./settings.ts";

/** Same shape as `Draft` in App.tsx: what is saved in a `.req.json` file. */
export type RequestFile = {
  method: string;
  url: string;
  headers: string;
  bodyType: string;
  body: string;
  auth: Auth;
  /** Values of the URL's `:name` segments (absent when there are none). */
  pathVars?: Record<string, string>;
  /** Only what Postman set differently from the defaults (absent when nothing was). */
  settings?: Partial<RequestSettings>;
  /** Absent for a request that has no script (and for cURL imports). */
  preScript?: string;
  testScript?: string;
  examples?: Example[];
};
export type ImportedEnv = { name: string; vars: string };
export type Imported =
  | {
      kind: "collection";
      name: string;
      /** `path` uses / for folders, already safe to use as a request name. */
      requests: { path: string; file: RequestFile }[];
      /**
       * What folders (and the collection itself, `path` `""`) share with their requests: the auth that requests saying
       * "inherit" use, and variables (`key: value` lines). `path` is a folder path like the ones above. Absent for an
       * import that has none (a cURL command, an older file).
       */
      folders?: { path: string; auth?: Auth; variables?: string; preScript?: string; testScript?: string }[];
      /** Variables to add as an environment (only from older files: a collection's own variables go to `folders` now). */
      env: ImportedEnv | null;
      /** Things in the file this app can't import yet, one sentence each. */
      notes: string[];
    }
  | { kind: "environment"; env: ImportedEnv };

type J = Record<string, unknown>;
export const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const text = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
export const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ");
export const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

/**
 * A note when Postman's order of requests is not the order this app runs them in. Here each folder's own requests come
 * first (by file name), then its sub-folders, the same as the runner's list; Postman may put a request between two folders.
 * `paths` are the imported requests in Postman's order.
 */
export function orderNote(paths: string[]): string | null {
  type Node = { files: string[]; dirs: Map<string, Node> };
  const root: Node = { files: [], dirs: new Map() };
  for (const p of paths) {
    const parts = p.split("/");
    let node = root;
    for (const d of parts.slice(0, -1)) {
      if (!node.dirs.has(d)) node.dirs.set(d, { files: [], dirs: new Map() });
      node = node.dirs.get(d)!;
    }
    node.files.push(parts[parts.length - 1]);
  }
  const lower = (s: string) => s.toLowerCase();
  const out: string[] = [];
  const walk = (node: Node, prefix: string) => {
    for (const f of node.files.sort((a, b) => (lower(a + ".req.json") < lower(b + ".req.json") ? -1 : 1))) out.push(prefix + f);
    for (const [d, child] of [...node.dirs].sort(([a], [b]) => (lower(a) < lower(b) ? -1 : 1))) walk(child, `${prefix}${d}/`);
  };
  walk(root, "");
  return out.join("\n") === paths.join("\n")
    ? null
    : "Postman runs these requests in its own order, which isn't kept: here they run by name, each folder's own requests first and then its sub-folders. Put numbers at the start of names (01 Login) to control the order.";
}

/** Windows treats these names (with any extension) as devices, not files. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** One folder or request name that the collection folder can store (mirrors `request_path` in collections.rs). */
export function fileSafe(name: string): string {
  let s = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").slice(0, 80);
  s = s.replace(/^[\s.]+|[\s.]+$/g, "") || "Untitled";
  return RESERVED.test(s.split(".")[0]) ? s + "_" : s;
}

export function parsePostman(source: string): Imported {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    throw new Error("not a JSON file");
  }
  // The Postman API wraps a collection as { collection: {...} }.
  const root = isObj(json) && isObj(json.collection) ? json.collection : json;
  if (isObj(root)) {
    if (Array.isArray(root.values)) {
      return { kind: "environment", env: { name: text(root.name) || "Imported environment", vars: varLines(root.values) } };
    }
    if (isObj(root.info) && Array.isArray(root.item)) return convertCollection(root);
    if (Array.isArray(root.requests)) throw new Error("this is an old Postman v1 collection; export it again as v2.1");
  }
  throw new Error("not a Postman collection or environment file");
}

/** Environment/variable list as `key: value` lines; disabled ones become `//` comment lines, which this app skips. */
/**
 * A note naming the variables (as `key: value` lines) that came in with no value, or null when every one has one. Postman
 * exports a variable's initial value and keeps the current one to itself, so a collection often arrives with its base URL
 * empty, and every request would go nowhere until it is set.
 */
export function emptyVarsNote(lines: string): string | null {
  const empty = lines
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("//"))
    .filter((l) => !l.slice(l.indexOf(":") + 1).trim())
    .map((l) => l.slice(0, l.indexOf(":")).trim());
  if (!empty.length) return null;
  return `Collection variables with no value in the file: ${empty.join(", ")}. Postman exports a variable's initial value and keeps the current one to itself, so set them in Collection variables (or in an environment) before sending.`;
}

export function varLines(values: unknown[]): string {
  return values
    .filter(isObj)
    .filter((v) => text(v.key))
    .map((v) => {
      const line = `${text(v.key)}: ${oneLine(text(v.value))}`;
      return v.disabled === true || v.enabled === false ? `// ${line}` : line;
    })
    .join("\n");
}

function convertCollection(c: J): Imported {
  const info = c.info as J;
  const name = text(info.name) || "Imported collection";
  const unsupportedAuth = new Map<string, number>();
  const authNotes = new Set<string>();
  const unsupportedBody = new Map<string, number>();
  const formFieldNotes = new Map<string, number>(); // what happened to form fields that didn't fit, with a count each
  let inheritedScripts = 0; // requests that got a folder's or the collection's script added to their own
  let importedScripts = 0;
  let importedExamples = 0;
  let importedFiles = 0; // file fields and binary bodies: each is a path on the computer the collection came from
  const requests: { path: string; file: RequestFile }[] = [];
  const used = new Set<string>(); // lowercase "folder/name", since Windows ignores case

  // Postman allows two requests with one name; here each is a file, so the second becomes "Name (2)".
  const claim = (folder: string, wanted: string) => {
    const base = fileSafe(wanted);
    let leaf = base;
    for (let n = 2; used.has(`${folder}/${leaf}`.toLowerCase()); n++) leaf = `${base} (${n})`;
    used.add(`${folder}/${leaf}`.toLowerCase());
    return leaf;
  };

  // Postman auth and scripts are inherited collection -> folder -> request. Auth stays inherited here too: a folder or the
  // collection that sets one gets it in its `folder.json`, and a request that doesn't set its own is "inherit". Scripts
  // have no such place yet, so the ones above a request are copied into it.
  // The collection itself: no auth unless it says so, and its own variables (collection variables, a scope of their own).
  const vars = varLines(list(c.variable));
  const folders: { path: string; auth?: Auth; variables?: string }[] = [{ path: "", auth: convertAuth(c.auth, new Map(), new Set()), ...(vars ? { variables: vars } : {}) }];
  const walk = (items: unknown[], folder: string, inherited: unknown, behavior: Partial<RequestSettings>, scripts: Scripts) => {
    for (const item of items) {
      if (!isObj(item)) continue;
      // v2.0 allows `request` to be just a URL string.
      const r: J = isObj(item.request) ? item.request : {};
      // A folder keeps its auth on the item; a request keeps it inside `request`.
      const set = Array.isArray(item.item) ? item.auth : r.auth;
      const explicit = isObj(set) && set.type !== "inherit";
      const own = explicit ? set : inherited;
      const settings = behaviorOf(item.protocolProfileBehavior, behavior);
      if (Array.isArray(item.item)) {
        const sub = fileSafe(text(item.name) || "Untitled folder");
        const here = addScripts(scripts, `folder "${oneLine(text(item.name) || sub)}"`, scriptOf(item.event, "prerequest"), scriptOf(item.event, "test"));
        const path = folder ? `${folder}/${sub}` : sub;
        const folderVars = varLines(list(item.variable)); // Postman's schema allows them on a folder too
        if (explicit || folderVars) {
          // auth is counted and noted per request below
          folders.push({ path, ...(explicit ? { auth: convertAuth(set, new Map(), new Set()) } : {}), ...(folderVars ? { variables: folderVars } : {}) });
        }
        walk(item.item, path, own, settings, here);
        continue;
      }
      const mine = addScripts(scripts, "this request", scriptOf(item.event, "prerequest"), scriptOf(item.event, "test"));
      const preScript = joinScripts(mine.pre);
      const testScript = joinScripts(mine.test);
      if (scripts.pre.length || scripts.test.length) inheritedScripts++;
      if (preScript || testScript) importedScripts++;
      const examples = list(item.response).filter(isObj).map(convertExample);
      importedExamples += examples.length;
      const body = convertBody(r.body, unsupportedBody, formFieldNotes, () => importedFiles++);
      const headers = headerLines(r.header);
      const leaf = claim(folder, text(item.name) || "Untitled request");
      // Converted for every request, so the notes count each one that ends up with an auth this app can't do.
      const converted = convertAuth(own, unsupportedAuth, authNotes);
      requests.push({
        path: folder ? `${folder}/${leaf}` : leaf,
        file: {
          method: text(r.method).toUpperCase() || "GET",
          url: urlOf(typeof item.request === "string" ? item.request : r.url, false),
          ...pathVarsOf(isObj(r.url) ? list(r.url.variable) : []),
          headers: headers.join("\n"),
          bodyType: body.bodyType,
          body: body.body,
          auth: explicit ? converted : { type: "inherit" },
          ...(Object.keys(settings).length ? { settings } : {}),
          preScript,
          testScript,
          examples,
        },
      });
    }
  };
  const collectionScripts = addScripts(noScripts, `collection "${oneLine(name)}"`, scriptOf(c.event, "prerequest"), scriptOf(c.event, "test"));
  walk(c.item as unknown[], "", c.auth, behaviorOf(c.protocolProfileBehavior, {}), collectionScripts);

  const notes: string[] = [];
  if (importedScripts) notes.push(`${importedScripts} request(s) have scripts, which run when you press Send. Read scripts from files you don't trust first.`);
  if (inheritedScripts) notes.push(inheritedScriptsNote(inheritedScripts));
  for (const [type, n] of unsupportedAuth) notes.push(`${n} request(s) use "${type}" auth, which is not supported yet, so they have no auth.`);
  notes.push(...authNotes);
  if (importedExamples) notes.push(`${importedExamples} saved example(s) were imported with their requests (Examples tab).`);
  for (const [mode, n] of unsupportedBody) {
    notes.push(mode === NO_FILE ? `${n} request(s) have a binary body with no file chosen, so the body was left empty.` : `${n} request(s) have a "${mode}" body, which is not supported yet, so the body was left empty.`);
  }
  if (importedFiles) notes.push(`${importedFiles} file(s) in request bodies are referenced by the path they had in Postman. Check that each is at that path on this computer (the desktop app and the command line read them; a browser can't).`);
  for (const [what, n] of formFieldNotes) notes.push(`${n} form field(s) ${what}.`);
  const empty = emptyVarsNote(vars);
  if (empty) notes.push(empty);
  const order = orderNote(requests.map((r) => r.path));
  if (order) notes.push(order);

  return { kind: "collection", name, requests, folders, env: null, notes };
}

/**
 * Postman's `protocolProfileBehavior` (on the collection, a folder or a request) as this app's settings. Like auth it is
 * inherited downwards and the nearest one wins; the two it has that are settings here are `followRedirects` and `strictSSL`
 * (the certificate check). Postman's timeout is an app setting, not part of a collection, so there is none to import.
 */
function behaviorOf(v: unknown, parent: Partial<RequestSettings>): Partial<RequestSettings> {
  if (!isObj(v)) return parent;
  return {
    ...parent,
    ...(typeof v.followRedirects === "boolean" ? { followRedirects: v.followRedirects } : {}),
    ...(typeof v.strictSSL === "boolean" ? { verifySsl: v.strictSSL } : {}),
  };
}

/** A response saved under a request in Postman (`response: [{ name, originalRequest, code, status, header, body }]`). */
function convertExample(r: J): Example {
  const o = isObj(r.originalRequest) ? r.originalRequest : {};
  const body = convertBody(o.body, new Map(), new Map()); // a body or field this app can't hold just comes out empty here
  return {
    name: text(r.name) || "Example",
    savedAt: "", // Postman doesn't record when
    request: { method: text(o.method).toUpperCase() || "GET", url: urlOf(o.url), bodyType: body.bodyType, body: body.body },
    response: {
      status: Number(r.code) > 0 ? Number(r.code) : 200,
      statusText: text(r.status),
      headers: list(r.header).filter((h): h is J => isObj(h) && !!text(h.key)).map((h) => [text(h.key), oneLine(text(h.value))] as [string, string]),
      body: text(r.body),
    },
  };
}

/** One script, and whose it is: "collection \"Shop\"", "folder \"Auth\"" or "this request". */
export type ScriptPart = { from: string; code: string };
/** The scripts above a request that apply to it, in the order they run. */
export type Scripts = { pre: ScriptPart[]; test: ScriptPart[] };
export const noScripts: Scripts = { pre: [], test: [] };

/** `scripts` with this level's added at the end (a level with no script adds nothing). */
export const addScripts = (scripts: Scripts, from: string, pre: string, test: string): Scripts => ({
  pre: pre.trim() ? [...scripts.pre, { from, code: pre }] : scripts.pre,
  test: test.trim() ? [...scripts.test, { from, code: test }] : scripts.test,
});

/**
 * Postman runs the collection's script, then the folder's, then the request's, each as a script of its own, both before
 * the request is sent and after the response (its documentation says that order holds for both). A request here has one
 * script of each kind, so several are joined in that order, each in a block of its own so a `const` in one can't clash
 * with the same name in another. A single script is returned as it was written.
 */
export function joinScripts(parts: ScriptPart[]): string {
  if (parts.length <= 1) return parts[0]?.code ?? "";
  return parts.map((p) => `// ${p.from}\n{\n${p.code}\n}`).join("\n\n");
}

export const inheritedScriptsNote = (n: number) =>
  `${n} request(s) got the script of their folder or collection added to their own, in the order Postman runs them (collection, then folder, then request). Each copy stands alone: editing one changes only that request.`;

/** The script of one kind ("prerequest" or "test") from an item's events; exec is a list of lines or one string. */
function scriptOf(events: unknown, listen: string): string {
  const code = list(events)
    .filter((e): e is J => isObj(e) && e.listen === listen && isObj(e.script))
    .map((e) => {
      const exec = (e.script as J).exec;
      return Array.isArray(exec) ? exec.map(text).join("\n") : text(exec);
    })
    .join("\n");
  return code.trim() ? code : "";
}

/** Postman stores auth settings as [{key, value}] (v2.1) or a plain object (v2.0). */
function attrs(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(v)) {
    for (const a of v) if (isObj(a) && typeof a.key === "string") out[a.key] = text(a.value);
  } else if (isObj(v)) {
    for (const [k, val] of Object.entries(v)) out[k] = text(val);
  }
  return out;
}

export function convertAuth(pm: unknown, unsupported: Map<string, number>, notes: Set<string>): Auth {
  if (!isObj(pm)) return { type: "none" };
  const type = text(pm.type);
  const a = attrs(pm[type]);
  switch (type) {
    case "oauth2": {
      // A token pasted into Postman's "Current token" box, with no token URL to get another from, is just a Bearer token.
      if (a.accessToken && !a.accessTokenUrl) return { type: "bearer", token: a.accessToken };
      const grant = a.grant_type || "authorization_code";
      const code = grant === "authorization_code" || grant === "authorization_code_with_pkce";
      if (!code && grant !== "client_credentials") {
        bump(unsupported, `oauth2 (${grant})`); // password and implicit grants
        return { type: "none" };
      }
      if (a.addTokenTo === "queryParams") notes.add("OAuth 2.0 requests that add the token to the query string send it as an Authorization header instead.");
      if (code) notes.add(`The OAuth 2.0 callback URL was set to ${DEFAULT_REDIRECT}; register that with your provider.`);
      return {
        type: "oauth2",
        grant: code ? "authorization_code" : "client_credentials",
        tokenUrl: a.accessTokenUrl ?? "",
        authUrl: code ? (a.authUrl ?? "") : "",
        clientId: a.clientId ?? "",
        clientSecret: a.clientSecret ?? "",
        scope: a.scope ?? "",
        clientAuth: a.client_authentication === "body" ? "body" : "basic",
        pkce: grant === "authorization_code_with_pkce",
        redirectUri: DEFAULT_REDIRECT, // Postman's own callback page can't be used here
      };
    }
    case "bearer":
      return { type: "bearer", token: a.token ?? "" };
    case "basic":
      return { type: "basic", username: a.username ?? "", password: a.password ?? "" };
    case "digest":
      // The rest of what Postman keeps for Digest (realm, nonce, opaque...) comes from the server's challenge here.
      if (a.realm || a.nonce || a.opaque || a.clientNonce) notes.add("Digest auth takes the realm, nonce and opaque value from the server's challenge, so any set in Postman were left out.");
      return { type: "digest", username: a.username ?? "", password: a.password ?? "" };
    case "apikey":
      return { type: "apiKey", key: a.key ?? "", value: a.value ?? "", in: a.in === "query" ? "query" : "header" };
    case "awsv4":
      return { type: "awsv4", accessKey: a.accessKey ?? "", secretKey: a.secretKey ?? "", region: a.region ?? "", service: a.service ?? "", sessionToken: a.sessionToken ?? "" };
    case "oauth1": {
      const algorithm = a.signatureMethod || "HMAC-SHA1";
      if (!["HMAC-SHA1", "HMAC-SHA256", "PLAINTEXT"].includes(algorithm)) {
        bump(unsupported, `oauth1 (${algorithm})`);
        return { type: "none" };
      }
      if (String(a.addParamsToHeader) === "false") notes.add("OAuth 1.0 requests that add the parameters to the query or body send them as an Authorization header instead.");
      return { type: "oauth1", consumerKey: a.consumerKey ?? "", consumerSecret: a.consumerSecret ?? "", token: a.token ?? "", tokenSecret: a.tokenSecret ?? "", algorithm: algorithm as "HMAC-SHA1" };
    }
    case "jwt": {
      const algorithm = a.algorithm || "HS256";
      if (!/^HS(256|384|512)$/.test(algorithm) || String(a.isSecretBase64Encoded) === "true") {
        bump(unsupported, `jwt (${/^HS/.test(algorithm) ? "base64 secret" : algorithm})`);
        return { type: "none" };
      }
      if (a.addTokenTo === "queryParam") notes.add("JWT requests that add the token to the query string send it as an Authorization header instead.");
      return { type: "jwt", algorithm: algorithm as "HS256", secret: a.secret ?? "", payload: a.payload ?? "{}", prefix: a.headerPrefix ?? "Bearer" };
    }
    case "noauth":
    case "":
      return { type: "none" };
    default:
      bump(unsupported, type);
      return { type: "none" };
  }
}

function urlOf(u: unknown, fill = true): string {
  if (typeof u === "string") return u;
  if (!isObj(u)) return "";
  let url = text(u.raw);
  if (!url) {
    const host = Array.isArray(u.host) ? u.host.map(text).join(".") : text(u.host);
    const path = (Array.isArray(u.path) ? u.path : [u.path]).map((p) => (isObj(p) ? text(p.value) : text(p))).filter(Boolean).join("/");
    const query = list(u.query)
      .filter((q): q is J => isObj(q) && !!text(q.key) && q.disabled !== true)
      .map((q) => `${text(q.key)}=${text(q.value)}`)
      .join("&");
    url = `${u.protocol ? text(u.protocol) + "://" : ""}${host}${u.port ? ":" + text(u.port) : ""}${path ? "/" + path : ""}${query ? "?" + query : ""}`;
  }
  return fill ? fillPathVars(url, list(u.variable)) : url;
}

/** A request keeps its path variables' values beside the URL, as the Params tab does. */
export function pathVarsOf(vars: unknown[]): { pathVars?: Record<string, string> } {
  const set = vars.filter(isObj).filter((v) => v.disabled !== true && text(v.key) && text(v.value));
  return set.length ? { pathVars: Object.fromEntries(set.map((v) => [text(v.key), text(v.value)])) } : {};
}

/** A saved example records what was sent, so its path variables (`/users/:id`) are filled in. */
export function fillPathVars(url: string, vars: unknown[]): string {
  for (const v of vars) {
    if (isObj(v) && v.disabled !== true && text(v.key) && text(v.value)) {
      url = url.replace(new RegExp(`(?<=/):${text(v.key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[/?#]|$)`, "g"), () => text(v.value));
    }
  }
  return url;
}

function headerLines(h: unknown): string[] {
  if (typeof h === "string") return h.split(/\r?\n/).filter((l) => l.trim());
  return list(h)
    .filter(isObj)
    .filter((x) => text(x.key))
    .map((x) => {
      const line = `${text(x.key)}: ${oneLine(text(x.value))}`;
      return x.disabled === true ? `// ${line}` : line;
    });
}

// Percent-encode, but leave {{variables}} alone so they still resolve when the request is sent.
export const encodeKeepVars = (s: string) => s.split(/(\{\{[^}]*\}\})/).map((p, i) => (i % 2 ? p : encodeURIComponent(p))).join("");
/** The key under which "unsupported" bodies count a binary body that has no file (it isn't a mode this app lacks). */
const NO_FILE = "file without a path";
// Postman's raw language -> body type. Any other language (yaml, ...) is plain text.
const RAW_BODY: Record<string, string> = { json: "json", xml: "xml", html: "html", javascript: "javascript" };

/**
 * Form fields as `name: value` lines, the form body's text. A disabled field is kept, commented out. A field the line
 * format can't hold is left out, and `notes` counts what was lost so the import summary can say so.
 */
export function formLines(fields: unknown[], mode: "urlencoded" | "formdata", notes: Map<string, number>, onFile?: () => void): string[] {
  const lines: string[] = [];
  for (const f of fields) {
    if (!isObj(f) || !text(f.key)) continue;
    const name = text(f.key).trim();
    if (/[:\r\n]/.test(name) || name.startsWith("//")) {
      bump(notes, "were left out: a field name can't contain a colon, start with //, or span lines");
      continue;
    }
    if (f.type === "file") {
      // `src` is a path, or a list of them (one part each), or empty when no file was chosen.
      const paths = (Array.isArray(f.src) ? f.src : [f.src]).map((s) => oneLine(text(s)).trim()).filter(Boolean);
      if (!paths.length) bump(notes, "were left out: a file field with no file chosen");
      for (const path of paths) {
        onFile?.();
        const line = `${name}: @${path}`;
        lines.push(f.disabled === true ? `// ${line}` : line);
      }
      continue;
    }
    const value = text(f.value);
    if (/[\r\n]/.test(value)) bump(notes, "had a line break in the value turned into a space");
    if (text(f.contentType)) bump(notes, "had their own Content-Type dropped");
    // A text value that starts with @ would be a file here, so it is escaped (multipart forms only: the other forms take it as it is).
    const escaped = f.type !== "file" && mode === "formdata" && value.startsWith("@") ? `\\${value}` : value;
    const line = `${name}: ${oneLine(escaped)}`;
    lines.push(f.disabled === true ? `// ${line}` : line);
  }
  return lines;
}

function convertBody(b: unknown, unsupported: Map<string, number>, formNotes: Map<string, number>, onFile?: () => void): { bodyType: string; body: string } {
  const none = { bodyType: "none", body: "" };
  if (!isObj(b) || b.disabled === true || typeof b.mode !== "string") return none;
  if (b.mode === "graphql") {
    const g = isObj(b.graphql) ? b.graphql : {};
    const query = text(g.query);
    return query ? { bodyType: "graphql", body: JSON.stringify({ query, variables: text(g.variables) }) } : none;
  }
  if (b.mode === "raw") {
    const raw = text(b.raw);
    const lang = isObj(b.options) && isObj(b.options.raw) ? text(b.options.raw.language) : "";
    return raw ? { bodyType: RAW_BODY[lang] ?? "text", body: raw } : none;
  }
  if (b.mode === "urlencoded" || b.mode === "formdata") {
    const lines = formLines(list(b[b.mode]), b.mode, formNotes, onFile);
    return lines.length ? { bodyType: b.mode, body: lines.join("\n") } : none;
  }
  if (b.mode === "file") {
    // A binary body: the file at `file.src` is sent as it is.
    const path = isObj(b.file) ? oneLine(text(b.file.src)).trim() : "";
    if (!path) {
      bump(unsupported, NO_FILE);
      return none;
    }
    onFile?.();
    return { bodyType: "binary", body: path };
  }
  bump(unsupported, b.mode); // graphql
  return none;
}
