// An OpenAPI 3 description (JSON or YAML) as a collection: one request per operation, a folder per first tag.
import { parse } from "yaml";
import type { Auth } from "./Auth";
import { DEFAULT_REDIRECT } from "./oauth.ts";
import { fileSafe, orderNote, type Imported } from "./postman.ts";

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): J => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ");
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

/** The description read from `source`, or null when the file is something else (so another importer can try it). */
export function parseOpenApi(source: string): Extract<Imported, { kind: "collection" }> | null {
  let doc: unknown;
  try {
    doc = parse(source); // JSON is YAML too
  } catch {
    return null;
  }
  if (!isObj(doc)) return null;
  if (str(doc.swagger).startsWith("2")) throw new Error("this is Swagger 2.0; convert it to OpenAPI 3 first (editor.swagger.io can)");
  if (!str(doc.openapi).startsWith("3")) return null;
  return convert(doc);
}

function convert(doc: J): Extract<Imported, { kind: "collection" }> {
  const name = str(obj(doc.info).title) || "Imported API";
  const vars = new Map<string, string>();
  const unsupported = new Set<string>();
  let skippedQuery = 0;
  let skippedBody = 0;

  /** Follows `$ref`s inside the file; a ref to another file or a loop gives an empty object. */
  const deref = (v: unknown, seen = new Set<string>()): J => {
    const node = obj(v);
    const ref = str(node.$ref);
    if (!ref) return node;
    if (!ref.startsWith("#/") || seen.has(ref)) return {};
    seen.add(ref);
    const at = ref.slice(2).split("/").reduce<unknown>((o, k) => obj(o)[k.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
    return deref(at, seen);
  };

  /** A value shaped like the schema, using its examples and defaults where it has them. */
  const sample = (schema: unknown, open: ReadonlySet<string> = new Set()): unknown => {
    const ref = str(obj(schema).$ref);
    if (ref && open.has(ref)) return null; // a schema that contains itself
    const inside = ref ? new Set([...open, ref]) : open;
    const s = deref(schema);
    for (const given of [s.example, list(s.examples)[0], s.default, s.const, list(s.enum)[0]]) if (given !== undefined) return given;
    if (open.size > 6) return null;
    if (s.allOf) return Object.assign({}, ...list(s.allOf).map((part) => obj(sample(part, inside))));
    const either = list(s.oneOf ?? s.anyOf)[0];
    if (either) return sample(either, inside);
    const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
    if (type === "object" || s.properties) return Object.fromEntries(Object.entries(obj(s.properties)).map(([k, v]) => [k, sample(v, inside)]));
    if (type === "array") return [sample(s.items, inside)];
    if (type === "integer" || type === "number") return 0;
    if (type === "boolean") return false;
    return type === "string" ? "string" : null;
  };

  /** The example a parameter or media type gives, or undefined. */
  const exampleOf = (p: J): unknown => {
    if (p.example !== undefined) return p.example;
    const named = Object.values(obj(p.examples))[0];
    if (named !== undefined) return deref(named).value;
    const s = deref(p.schema);
    return s.example ?? s.default ?? list(s.enum)[0];
  };
  const asText = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

  const variable = (key: string, value = "") => {
    if (!vars.has(key)) vars.set(key, value);
    return `{{${key}}}`;
  };

  const server = obj(list(doc.servers)[0]);
  const base = str(server.url)
    .replace(/\{([^}]+)\}/g, (_, k: string) => str(obj(obj(server.variables)[k]).default))
    .replace(/\/+$/, "");
  variable("baseUrl", base);

  const schemes = obj(obj(doc.components).securitySchemes);
  /** The auth for a `security` list: its first scheme. Secrets are left as variables to fill in. */
  const authOf = (security: unknown): Auth => {
    const id = Object.keys(obj(list(security)[0]))[0];
    if (!id) return { type: "none" };
    const s = deref(schemes[id]);
    const scheme = str(s.scheme).toLowerCase();
    if (s.type === "http" && scheme === "bearer") return { type: "bearer", token: variable("token") };
    if (s.type === "http" && (scheme === "basic" || scheme === "digest")) return { type: scheme, username: variable("username"), password: variable("password") };
    if (s.type === "apiKey" && (s.in === "header" || s.in === "query")) return { type: "apiKey", key: str(s.name), value: variable("apiKey"), in: s.in };
    if (s.type === "oauth2") {
      const flows = obj(s.flows);
      const code = obj(flows.authorizationCode);
      const flow = flows.authorizationCode ? code : obj(flows.clientCredentials);
      if (flows.authorizationCode || flows.clientCredentials) {
        return {
          type: "oauth2",
          grant: flows.authorizationCode ? "authorization_code" : "client_credentials",
          tokenUrl: str(flow.tokenUrl),
          authUrl: str(code.authorizationUrl),
          clientId: variable("clientId"),
          clientSecret: variable("clientSecret"),
          scope: list(obj(list(security)[0])[id]).map(str).join(" "),
          clientAuth: "basic",
          pkce: !!flows.authorizationCode,
          redirectUri: DEFAULT_REDIRECT,
        };
      }
    }
    unsupported.add(id);
    return { type: "none" };
  };

  const requests: { path: string; file: never }[] = [];
  const used = new Set<string>();
  for (const [route, raw] of Object.entries(obj(doc.paths))) {
    const item = deref(raw);
    for (const method of METHODS) {
      if (!isObj(item[method])) continue;
      const op = item[method] as J;
      // The operation's parameters replace the path's of the same place and name.
      const params = new Map<string, J>();
      for (const p of [...list(item.parameters), ...list(op.parameters)].map((p) => deref(p))) params.set(`${str(p.in)} ${str(p.name)}`, p);

      const query: string[] = [];
      const headers: string[] = [];
      const pathVars: Record<string, string> = {};
      for (const p of params.values()) {
        const key = str(p.name);
        const value = oneLine(asText(exampleOf(p)));
        if (p.in === "path" && value) pathVars[key] = value;
        if (p.in === "query") {
          if (p.required || value) query.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
          else skippedQuery++;
        }
        if (p.in === "header") headers.push(`${p.required ? "" : "// "}${key}: ${value}`);
      }

      let bodyType = "none";
      let body = "";
      const content = obj(deref(op.requestBody).content);
      const types = Object.keys(content);
      const type = types.find((t) => t.includes("json")) ?? types[0];
      if (type) {
        const media = obj(content[type]);
        const given = exampleOf(media) ?? sample(media.schema);
        if (type.includes("json")) {
          bodyType = "json";
          body = typeof given === "string" ? given : JSON.stringify(given, null, 2);
        } else if (type === "application/x-www-form-urlencoded" || type === "multipart/form-data") {
          bodyType = type.startsWith("multipart") ? "formdata" : "urlencoded";
          const fields = obj(deref(media.schema).properties);
          body = Object.entries(obj(given))
            .map(([k, v]) => (deref(fields[k]).format === "binary" ? `// ${k}: @` : `${k}: ${oneLine(asText(v))}`))
            .join("\n");
        } else if (typeof given === "string" && deref(media.schema).format !== "binary") {
          bodyType = type.includes("xml") ? "xml" : "text";
          body = given;
        } else skippedBody++;
      }

      const folder = str(list(op.tags)[0]) ? fileSafe(str(list(op.tags)[0])) : "";
      const wanted = fileSafe(str(op.summary) || str(op.operationId) || `${method.toUpperCase()} ${route}`);
      let leaf = wanted;
      for (let n = 2; used.has(`${folder}/${leaf}`.toLowerCase()); n++) leaf = `${wanted} (${n})`;
      used.add(`${folder}/${leaf}`.toLowerCase());

      requests.push({
        path: folder ? `${folder}/${leaf}` : leaf,
        file: {
          method: method.toUpperCase(),
          url: `{{baseUrl}}${route.replace(/\{([^}]+)\}/g, ":$1")}${query.length ? `?${query.join("&")}` : ""}`,
          ...(Object.keys(pathVars).length ? { pathVars } : {}),
          headers: headers.join("\n"),
          bodyType,
          body,
          auth: op.security ? authOf(op.security) : { type: "inherit" },
          preScript: "",
          testScript: "",
          examples: [],
        } as never,
      });
    }
  }

  const auth = authOf(doc.security);
  const variables = [...vars].map(([k, v]) => `${k}: ${oneLine(v)}`).join("\n");
  const notes: string[] = [];
  const empty = [...vars].filter(([k, v]) => !v || (k === "baseUrl" && !/^https?:\/\//i.test(v))).map(([k]) => k);
  if (empty.length) notes.push(`Set these in Collection variables before sending: ${empty.join(", ")}.`);
  if (skippedQuery) notes.push(`${skippedQuery} optional query parameter(s) with no example were left out.`);
  if (skippedBody) notes.push(`${skippedBody} request(s) have a body this import can't make up (a file, or no example), so it was left empty.`);
  if (unsupported.size) notes.push(`These security schemes aren't supported yet, so their requests have no auth: ${[...unsupported].join(", ")}.`);
  const order = orderNote(requests.map((r) => r.path));
  if (order) notes.push(order.replace("Postman runs these requests in its own order, which isn't kept: here they", "These requests"));

  return { kind: "collection", name, requests, folders: [{ path: "", auth, variables }], env: null, notes };
}
