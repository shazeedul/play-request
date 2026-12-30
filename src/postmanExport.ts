import { readBody } from "./graphql.ts";
import { queryRows } from "./url.ts";
import { parseFolder } from "./inherit.ts";

// A collection as a Postman Collection v2.1 file, the inverse of the importer in postman.ts: requests in their folders,
// what the folders and the collection share (auth, variables), scripts, saved examples and the settings Postman has.

const SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

type J = Record<string, unknown>;
type Item = J & { name: string };
type Group = Item & { item: Item[] };
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** `key: value` lines (`//` lines are disabled entries, as the importer writes them) as Postman's key/value list. */
function pairs(text: string): { key: string; value: string; disabled?: true }[] {
  const out: { key: string; value: string; disabled?: true }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    const disabled = line.startsWith("//");
    if (disabled) line = line.slice(2).trim();
    const colon = line.indexOf(":");
    if (!line || colon <= 0) continue; // a comment that isn't a `key: value` line, or a blank line
    out.push({ key: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim(), ...(disabled ? { disabled: true as const } : {}) });
  }
  return out;
}

const kv = (key: string, value: unknown) => ({ key, value: str(value), type: "string" });

/** This app's auth as Postman's. "Inherit" is no auth entry at all, which is how Postman says it. */
function authOf(auth: unknown, notes: Set<string>): J | undefined {
  if (!isObj(auth)) return undefined;
  switch (auth.type) {
    case "inherit":
      return undefined;
    case "none":
      return { type: "noauth" };
    case "bearer":
      return { type: "bearer", bearer: [kv("token", auth.token)] };
    case "basic":
      return { type: "basic", basic: [kv("username", auth.username), kv("password", auth.password)] };
    case "digest":
      return { type: "digest", digest: [kv("username", auth.username), kv("password", auth.password), kv("algorithm", "MD5")] };
    case "ntlm":
      return { type: "ntlm", ntlm: ["username", "password", "domain", "workstation"].map((k) => kv(k, auth[k as "username"])) };
    case "awsv4":
      return { type: "awsv4", awsv4: ["accessKey", "secretKey", "region", "service", "sessionToken"].map((k) => kv(k, auth[k])) };
    case "oauth1":
      return { type: "oauth1", oauth1: [...["consumerKey", "consumerSecret", "token", "tokenSecret"].map((k) => kv(k, auth[k])), kv("signatureMethod", auth.algorithm), kv("addParamsToHeader", "true")] };
    case "jwt":
      return { type: "jwt", jwt: [kv("algorithm", auth.algorithm), kv("secret", auth.secret), kv("payload", auth.payload), kv("headerPrefix", auth.prefix), kv("addTokenTo", "header")] };
    case "apiKey":
      return { type: "apikey", apikey: [kv("key", auth.key), kv("value", auth.value), kv("in", auth.in === "query" ? "query" : "header")] };
    case "oauth2": {
      const code = auth.grant === "authorization_code";
      notes.add("OAuth 2.0 settings were exported; tokens never are, so get a new one in Postman.");
      return {
        type: "oauth2",
        oauth2: [
          kv("grant_type", code ? (auth.pkce ? "authorization_code_with_pkce" : "authorization_code") : "client_credentials"),
          kv("accessTokenUrl", auth.tokenUrl),
          ...(code ? [kv("authUrl", auth.authUrl), kv("redirect_uri", auth.redirectUri)] : []),
          kv("clientId", auth.clientId),
          kv("clientSecret", auth.clientSecret),
          kv("scope", auth.scope),
          kv("client_authentication", auth.clientAuth === "body" ? "body" : "header"),
          kv("addTokenTo", "header"),
        ],
      };
    }
    default:
      return undefined;
  }
}

const LANGUAGES: Record<string, string> = { json: "json", text: "text", xml: "xml", html: "html", javascript: "javascript" };

/** A body as Postman's. A multipart value `@path` is a file field (`\@` is text that starts with @), as in the editor. */
function bodyOf(bodyType: string, body: string): J | undefined {
  if (bodyType === "graphql") return { mode: "graphql", graphql: readBody(body) };
  if (bodyType in LANGUAGES) return { mode: "raw", raw: body, options: { raw: { language: LANGUAGES[bodyType] } } };
  if (bodyType === "urlencoded") return { mode: "urlencoded", urlencoded: pairs(body) };
  if (bodyType === "formdata") {
    return {
      mode: "formdata",
      formdata: pairs(body).map(({ key, value, disabled }) =>
        value.startsWith("@")
          ? { key, type: "file", src: value.slice(1).trim(), ...(disabled ? { disabled } : {}) }
          : { key, value: value.startsWith("\\@") ? value.slice(1) : value, type: "text", ...(disabled ? { disabled } : {}) },
      ),
    };
  }
  if (bodyType === "binary") return { mode: "file", file: { src: body.trim() } };
  return undefined;
}

const lines = (script: unknown) => str(script).split(/\r?\n/);
function eventsOf(pre: unknown, test: unknown): J[] {
  return [
    ...(str(pre).trim() ? [{ listen: "prerequest", script: { type: "text/javascript", exec: lines(pre) } }] : []),
    ...(str(test).trim() ? [{ listen: "test", script: { type: "text/javascript", exec: lines(test) } }] : []),
  ];
}

const variablesOf = (text: string | undefined) => pairs(text ?? "").map(({ key, value, disabled }) => ({ key, value, type: "string", ...(disabled ? { disabled } : {}) }));

function exampleOf(e: unknown): J | null {
  if (!isObj(e) || !isObj(e.request) || !isObj(e.response)) return null;
  const req = e.request;
  const res = e.response;
  const body = bodyOf(str(req.bodyType), str(req.body));
  return {
    name: str(e.name) || "Example",
    originalRequest: { method: str(req.method) || "GET", header: [], url: str(req.url), ...(body ? { body } : {}) },
    code: Number(res.status) || 200,
    status: str(res.statusText),
    header: (Array.isArray(res.headers) ? res.headers : []).filter((h): h is [unknown, unknown] => Array.isArray(h) && h.length === 2).map(([k, v]) => ({ key: str(k), value: str(v) })),
    body: str(res.body),
  };
}

/**
 * With path variables Postman wants the URL as an object that lists them. It builds the URL it shows from the parts, not
 * from `raw`, so they are all written.
 */
function urlWithVars(url: string, vars: unknown) {
  if (!isObj(vars) || !Object.keys(vars).length) return url;
  const [, protocol, host, port, path = ""] = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/?#]*?)(?::(\d+))?(?:\/([^?#]*))?(?:[?#]|$)/i.exec(url) ?? [];
  const query = queryRows(url).map(([key, value]) => ({ key, value }));
  return {
    raw: url,
    ...(protocol ? { protocol } : {}),
    host: (host ?? "").split("."),
    ...(port ? { port } : {}),
    path: path.split("/"),
    ...(query.length ? { query } : {}),
    variable: Object.entries(vars).map(([key, value]) => ({ key, value: str(value) })),
  };
}

/** A Postman environment file. `// key: value` lines are its switched-off values. */
export function toPostmanEnv(name: string, vars: string): string {
  const values = pairs(vars).map(({ key, value, disabled }) => ({ key, value, enabled: !disabled }));
  return JSON.stringify({ name, values, _postman_variable_scope: "environment" }, null, 2) + "\n";
}

function requestItem(name: string, f: J, notes: Set<string>): Item {
  const auth = authOf(f.auth, notes);
  const body = bodyOf(str(f.bodyType), str(f.body));
  const settings = isObj(f.settings) ? f.settings : {};
  // Only what differs from the usual (follow redirects, check certificates), so an ordinary request carries nothing extra.
  const behavior: J = {
    ...(settings.followRedirects === false ? { followRedirects: false } : {}),
    ...(settings.verifySsl === false ? { strictSSL: false } : {}),
  };
  if (typeof settings.timeoutSecs === "number" && settings.timeoutSecs !== 30) notes.add("Request timeouts were left out: Postman keeps a timeout in its own settings, not in the collection.");
  const events = eventsOf(f.preScript, f.testScript);
  const examples = (Array.isArray(f.examples) ? f.examples : []).map(exampleOf).filter((e): e is J => e !== null);
  return {
    name,
    ...(events.length ? { event: events } : {}),
    ...(Object.keys(behavior).length ? { protocolProfileBehavior: behavior } : {}),
    request: {
      method: str(f.method).toUpperCase() || "GET",
      header: pairs(str(f.headers)),
      ...(body ? { body } : {}),
      url: urlWithVars(str(f.url), f.pathVars),
      ...(auth ? { auth } : {}),
    },
    response: examples,
  };
}

/**
 * The text of a Postman Collection v2.1 file. `requests` are the request files (as saved) by name, in list order;
 * `folders` are the folder.json files by folder path (`""` is the collection's own). What can't be carried over is said in
 * `notes`; a file that isn't valid JSON is left out and named there.
 */
export function toPostman(name: string, requests: { path: string; text: string }[], folders: { path: string; text: string }[]): { text: string; notes: string[] } {
  const notes = new Set<string>();
  const skipped: string[] = [];
  const root: Group = { name, item: [] };
  const groups = new Map<string, Group>([["", root]]);
  const groupFor = (path: string): Group => {
    const have = groups.get(path);
    if (have) return have;
    const cut = path.lastIndexOf("/");
    const parent = groupFor(cut < 0 ? "" : path.slice(0, cut));
    const group: Group = { name: path.slice(cut + 1), item: [] };
    parent.item.push(group);
    groups.set(path, group);
    return group;
  };

  for (const { path, text } of requests) {
    let file: unknown;
    try {
      file = JSON.parse(text);
    } catch {
      skipped.push(path);
      continue;
    }
    if (!isObj(file)) {
      skipped.push(path);
      continue;
    }
    const cut = path.lastIndexOf("/");
    groupFor(cut < 0 ? "" : path.slice(0, cut)).item.push(requestItem(path.slice(cut + 1), file, notes));
  }

  // What each folder (and the collection) shares: auth, which requests that set none inherit, and its variables.
  for (const { path, text } of folders) {
    let settings;
    try {
      settings = parseFolder(text, path);
    } catch {
      skipped.push(`${path ? path + "/" : ""}folder.json`);
      continue;
    }
    const group = groupFor(path);
    const auth = authOf(settings.auth, notes);
    if (auth) group.auth = auth;
    const events = eventsOf(settings.preScript, settings.testScript);
    if (events.length) group.event = events;
    const variable = variablesOf(settings.variables);
    if (variable.length) {
      if (path) notes.add("Folder variables were kept on their folders; Postman only reads the collection's, so move them there if a request needs them.");
      group.variable = variable;
    }
  }

  const { item, auth, variable, event } = root;
  const collection = {
    info: { name, schema: SCHEMA },
    item,
    ...(auth ? { auth } : {}),
    ...(variable ? { variable } : {}),
    ...(event ? { event } : {}),
  };
  if (skipped.length) notes.add(`Left out because the file isn't valid JSON: ${skipped.join(", ")}.`);
  return { text: JSON.stringify(collection, null, 2) + "\n", notes: [...notes] };
}
