import { Ajv } from "ajv";
import * as chai from "chai";
import * as cheerio from "cheerio";
import moment from "moment";
import * as xml2js from "xml2js";
import _ from "lodash";
import * as uuid from "uuid";
// Relative imports carry the .ts extension so Node can run this file in the tests (Vite and tsc accept it too).
import { CryptoJS } from "./cryptojs.ts";
import { dynamicValue } from "./dynamic.ts";
import { encodeKeepVars } from "./postman.ts";
import { splitScopes } from "./scopes.ts";
import { oneLine, parseVars, type VarChanges } from "./vars.ts";

export type ScriptKind = "prerequest" | "test";
export type ScriptRequestData = { method: string; url: string; headers: string; bodyType: string; body: string };
/** Same shape as `Res` in src-tauri/src/http.rs. */
export type ScriptResponseData = { status: number; statusText: string; headers: [string, string][]; body: string; size: number; ms: number };
export type ScriptContext = {
  kind: ScriptKind;
  requestName: string;
  request: ScriptRequestData;
  /** Every variable, as `key: value` lines: the active environment, then the folders' and the collection's, then the globals (see scopes.ts). */
  vars: string;
  /** Variables set earlier for this one send (by the pre-request script). */
  local: Record<string, string>;
  response?: ScriptResponseData;
  /** The stored cookies for the request's address, by name. */
  cookies?: Record<string, string>;
  /** This iteration's row of a data file in a collection run (column name -> value). */
  data?: Record<string, string>;
  /** Which iteration of how many a collection run is on; 0 of 1 for a single Send. */
  iteration?: number;
  iterationCount?: number;
};
export type TestResult = { name: string; passed: boolean; error?: string };
export type LogLine = { level: string; text: string };
export type ScriptResult = {
  /** Set when the script itself threw (a failed test is not an error). */
  error: string;
  tests: TestResult[];
  logs: LogLine[];
  /** The request after the script; unchanged for a test script. */
  request: ScriptRequestData;
  env: VarChanges;
  /** What `pm.collectionVariables` and `pm.globals` changed (absent from older callers, which meant nothing). */
  collection?: VarChanges;
  globals?: VarChanges;
  local: Record<string, string>;
  /** What setNextRequest was last called with: a request name, null to end the iteration, or undefined if never called. */
  next?: string | null;
};
export type HostRequest = {
  method: string;
  url: string;
  headers: [string, string][];
  body: string | null;
  /** `pm.execution.runRequest`: a saved request to run instead (the fields above are unused), with what this script has set so far. */
  saved?: { name: string; changes: { env: VarChanges; collection: VarChanges; globals: VarChanges } };
};
export type Host = { sendRequest(req: HostRequest): Promise<ScriptResponseData> };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const asText = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const same = (a: string) => a;

function show(v: unknown): string {
  if (typeof v === "string" || typeof v === "bigint") return String(v);
  if (v instanceof Error) return v.message;
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? String(x) : x)) ?? String(v);
  } catch {
    return String(v);
  }
}

type Pair = { key: string; value: string };

/** Postman's header and query lists: add / upsert / remove / get / has. */
class PairList {
  items: Pair[];
  dirty = false;
  ci: boolean;
  enc: (s: string) => string;
  dec: (s: string) => string;
  constructor(items: Pair[], ci: boolean, enc: (s: string) => string, dec: (s: string) => string) {
    this.items = items;
    this.ci = ci;
    this.enc = enc;
    this.dec = dec;
  }
  match(item: Pair, key: unknown) {
    const a = this.dec(item.key);
    const b = String(key);
    return this.ci ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
  pair(h: unknown): Pair {
    if (typeof h === "string") {
      const i = h.indexOf(":");
      return { key: this.enc(h.slice(0, i < 0 ? h.length : i).trim()), value: this.enc(i < 0 ? "" : h.slice(i + 1).trim()) };
    }
    const o = (h ?? {}) as { key?: unknown; value?: unknown };
    return { key: this.enc(String(o.key)), value: this.enc(String(o.value ?? "")) };
  }
  add(h: unknown) {
    this.items.push(this.pair(h));
    this.dirty = true;
  }
  upsert(h: unknown) {
    const p = this.pair(h);
    const i = this.items.findIndex((x) => this.match(x, this.dec(p.key)));
    if (i < 0) this.items.push(p);
    else this.items[i] = p;
    this.dirty = true;
  }
  remove(key: unknown) {
    this.items = this.items.filter((x) => !this.match(x, key));
    this.dirty = true;
  }
  get(key: unknown) {
    const found = this.items.find((x) => this.match(x, key));
    return found && this.dec(found.value);
  }
  has(key: unknown) {
    return this.items.some((x) => this.match(x, key));
  }
  toObject() {
    return Object.fromEntries(this.items.map((x) => [this.dec(x.key), this.dec(x.value)]));
  }
  each(fn: (p: Pair) => void) {
    this.items.forEach((x) => fn({ key: this.dec(x.key), value: this.dec(x.value) }));
  }
  count() {
    return this.items.length;
  }
}

const headerList = (pairs: [string, string][]) => new PairList(pairs.map(([key, value]) => ({ key, value })), true, same, same);

function parseUrl(raw: string) {
  const hash = raw.indexOf("#");
  const noHash = hash < 0 ? raw : raw.slice(0, hash);
  const q = noHash.indexOf("?");
  const items = (q < 0 ? "" : noHash.slice(q + 1)).split("&").filter(Boolean).map((p) => {
    const eq = p.indexOf("=");
    return eq < 0 ? { key: p, value: "" } : { key: p.slice(0, eq), value: p.slice(eq + 1) };
  });
  const query = new PairList(items, false, encodeKeepVars, decode);
  return {
    query,
    // The text is only rebuilt when the query was edited, so an untouched URL is sent exactly as typed.
    toString: () =>
      !query.dirty ? raw : (q < 0 ? noHash : noHash.slice(0, q)) + (query.items.length ? "?" + query.items.map((x) => `${x.key}=${x.value}`).join("&") : "") + (hash < 0 ? "" : raw.slice(hash)),
    get raw() {
      return this.toString();
    },
  };
}

const fail = (message: string): never => {
  const e = new Error(message);
  e.name = "AssertionError";
  throw e;
};

// pm.response.to.be.<name>
const STATUS_RULES: [string, (s: number) => boolean, string][] = [
  ["ok", (s) => s === 200, "200 OK"],
  ["accepted", (s) => s === 202, "202 Accepted"],
  ["badRequest", (s) => s === 400, "400 Bad Request"],
  ["unauthorized", (s) => s === 401, "401 Unauthorized"],
  ["forbidden", (s) => s === 403, "403 Forbidden"],
  ["notFound", (s) => s === 404, "404 Not Found"],
  ["rateLimited", (s) => s === 429, "429 Too Many Requests"],
  ["info", (s) => s >= 100 && s < 200, "an informational (1xx) response"],
  ["success", (s) => s >= 200 && s < 300, "a success (2xx) response"],
  ["redirection", (s) => s >= 300 && s < 400, "a redirect (3xx) response"],
  ["clientError", (s) => s >= 400 && s < 500, "a client error (4xx) response"],
  ["serverError", (s) => s >= 500 && s < 600, "a server error (5xx) response"],
  ["error", (s) => s >= 400 && s < 600, "an error (4xx or 5xx) response"],
];

/** `pm.response.to.have.<name>`, and with `negated` the `.not` form of each. */
function haveRules(res: ScriptResponseData, headers: PairList, negated: boolean) {
  const check = (ok: boolean, what: string, got = "") => ok !== negated || fail(`expected response ${negated ? "not " : ""}to ${what}${negated ? "" : got}`);
  // undefined when the body isn't JSON (JSON itself has no undefined)
  const parsed = (): unknown => {
    try {
      return JSON.parse(res.body);
    } catch {
      return undefined;
    }
  };
  return {
    status: (expected: number | string) =>
      typeof expected === "number"
        ? check(res.status === expected, `have status code ${expected}`, ` but got ${res.status}`)
        : check(res.statusText === expected, `have status reason ${expected}`, ` but got ${res.statusText}`),
    header: (name: string, value?: string) =>
      value === undefined || !headers.has(name)
        ? check(headers.has(name), `have header ${name}`)
        : headers.get(name) === value !== negated || fail(`expected response header ${name} ${negated ? "not " : ""}to be ${value}${negated ? "" : ` but got ${headers.get(name)}`}`),
    body: (expected?: string | RegExp) =>
      expected === undefined
        ? check(res.body.length > 0, "have a body")
        : check(typeof expected === "string" ? res.body === expected : expected.test(res.body), `have a body matching ${expected}`, ` but got ${res.body.slice(0, 200)}`),
    // As in Postman: nothing (the body is JSON), an object (it equals the body), or a path and optionally its value.
    jsonBody: (...args: unknown[]) => {
      const json = parsed();
      const [path, value] = args;
      if (!args.length) return check(json !== undefined, "have a JSON body");
      if (typeof path === "object" && path !== null && !Array.isArray(path)) return check(_.isEqual(json, path), `have a JSON body equal to ${show(path)}`, ` but got ${res.body.slice(0, 200)}`);
      const at = path as string;
      if (args.length === 1) return check(_.has(json, at), `have "${at}" in its JSON body`);
      return check(_.has(json, at) && _.isEqual(_.get(json, at), value), `have ${show(value)} at "${at}" in its JSON body`, ` but got ${show(_.get(json, at))}`);
    },
    // A body that isn't JSON or a schema that isn't one throws, so `.not` can't turn either into a pass.
    jsonSchema: (schema: object, options?: object) => {
      const ajv = new Ajv({ allErrors: true, strict: false, logger: false, ...options }); // unknown formats and keywords are ignored
      const ok = ajv.validate(schema, JSON.parse(res.body));
      return check(ok, "match the JSON schema", `: ${ajv.errorsText()}`);
    },
  };
}

function makeResponse(res: ScriptResponseData) {
  const be: Record<string, unknown> = {};
  for (const [name, ok, what] of STATUS_RULES) {
    Object.defineProperty(be, name, { enumerable: true, get: () => ok(res.status) || fail(`expected response to be ${what} but got ${res.status}`) });
  }
  const headers = headerList(res.headers);
  const json = () => JSON.parse(res.body);
  Object.defineProperty(be, "withBody", { enumerable: true, get: () => res.body.length > 0 || fail("expected response to have a body") });
  Object.defineProperty(be, "json", {
    enumerable: true,
    get: () => {
      try {
        json();
        return true;
      } catch {
        return fail("expected response body to be JSON");
      }
    },
  });
  return {
    code: res.status,
    status: res.statusText,
    responseTime: res.ms,
    responseSize: res.size,
    headers,
    json,
    text: () => res.body,
    to: {
      be,
      have: { ...haveRules(res, headers, false), not: haveRules(res, headers, true) },
      not: { have: haveRules(res, headers, true) },
    },
  };
}

/** Turns what a script passes to pm.sendRequest (a URL string or a Postman-style request object) into a plain request. */
function toHostRequest(input: unknown): HostRequest {
  const o = (typeof input === "string" ? { url: input } : (input ?? {})) as Record<string, any>;
  const url = String((typeof o.url === "object" && o.url !== null ? (o.url.raw ?? o.url) : o.url) ?? "");
  const rawHeaders = o.header ?? o.headers;
  const headers: [string, string][] =
    typeof rawHeaders === "string"
      ? parseVars(rawHeaders)
      : rawHeaders instanceof PairList
        ? rawHeaders.items.map((x) => [x.key, x.value])
        : Array.isArray(rawHeaders)
          ? rawHeaders.map((h: any) => [String(h.key), String(h.value ?? "")] as [string, string])
          : Object.entries(rawHeaders ?? {}).map(([k, v]) => [k, String(v)] as [string, string]);
  const has = (name: string) => headers.some(([k]) => k.toLowerCase() === name);
  const b = o.body;
  let body: string | null = null;
  if (typeof b === "string") body = b;
  else if (b && typeof b === "object" && b.mode === "raw") {
    body = String(b.raw ?? "");
    if (b.options?.raw?.language === "json" && !has("content-type")) headers.push(["Content-Type", "application/json"]);
  } else if (b && typeof b === "object" && b.mode === "urlencoded") {
    body = (Array.isArray(b.urlencoded) ? b.urlencoded : [])
      .filter((p: any) => p && !p.disabled)
      .map((p: any) => `${encodeKeepVars(String(p.key))}=${encodeKeepVars(String(p.value ?? ""))}`)
      .join("&");
    if (!has("content-type")) headers.push(["Content-Type", "application/x-www-form-urlencoded"]);
  } else if (b && typeof b === "object" && b.mode) {
    throw new Error(`pm.sendRequest: a "${b.mode}" body isn't supported yet`);
  }
  return { method: String(o.method ?? "GET").toUpperCase(), url, headers, body };
}

// Not a security boundary (the worker is); these just match Postman, where scripts have to use pm.sendRequest.
const HIDDEN_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "importScripts", "postMessage"];
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;

/**
 * Runs one pre-request or test script with the `pm` API. Pure and synchronous-looking on purpose: the only way out to
 * the network is `host.sendRequest`, so this runs the same in a Web Worker and in the Node tests.
 */
export async function execute(source: string, ctx: ScriptContext, host: Host): Promise<ScriptResult> {
  const logs: LogLine[] = [];
  const log = (level: string) => (...args: unknown[]) => {
    if (logs.length < 1000) logs.push({ level, text: args.map(show).join(" ").slice(0, 10000) });
  };
  const consoleApi = { log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") };

  // ---- variables ----
  // The text holds every scope (see scopes.ts): the environment, the folders' and the collection's variables, the globals.
  const parts = splitScopes(ctx.vars);
  const firsts = (text: string) => {
    const m = new Map<string, string>();
    for (const [k, v] of parseVars(text)) if (!m.has(k)) m.set(k, v); // the first match is the one used when sending
    return m;
  };
  const initial = firsts(parts.env);
  const initialCollection = firsts(parts.folders.map((f) => f.text).join("\n")); // nearest folder first
  const initialGlobals = firsts(parts.globals);
  const env = new Map<string, unknown>(initial);
  const collection = new Map<string, unknown>(initialCollection);
  const globals = new Map<string, unknown>(initialGlobals);
  const local = new Map<string, unknown>(Object.entries(ctx.local));
  const data = ctx.data ?? {};
  const hasData = (k: unknown) => Object.prototype.hasOwnProperty.call(data, String(k));
  // Postman's order: local variables, this iteration's data row, the environment, the collection, the globals.
  const lookup = (k: unknown) => {
    const key = String(k);
    for (const m of [local, null, env, collection, globals]) {
      if (m === null) {
        if (hasData(key)) return data[key];
      } else if (m.has(key)) return m.get(key);
    }
    return undefined;
  };
  const replaceIn = (s: unknown) =>
    String(s).replace(/\{\{([^{}]*)\}\}/g, (m, name: string) => (lookup(name) === undefined ? (dynamicValue(name) ?? m) : asText(lookup(name))));
  const scope = (map: Map<string, unknown>) => ({
    get: (k: unknown) => map.get(String(k)),
    set(k: unknown, v: unknown) {
      const key = String(k);
      if (!key.trim() || /[:\r\n]/.test(key)) throw new Error(`Variable name "${key}" can't be empty or contain ":" or line breaks`);
      if (/[\r\n]/.test(asText(v))) consoleApi.warn(`Variable "${key}" has line breaks; they are replaced with spaces when saved.`);
      map.set(key, v);
    },
    unset: (k: unknown) => void map.delete(String(k)),
    has: (k: unknown) => map.has(String(k)),
    clear: () => map.clear(),
    toObject: () => Object.fromEntries(map),
    replaceIn,
  });
  // Each scope has its own; local variables last for this one send.
  const envApi = scope(env);
  const collectionApi = scope(collection);
  const globalsApi = scope(globals);
  const localApi = scope(local);
  const variables = {
    ...localApi,
    get: lookup,
    has: (k: unknown) => lookup(k) !== undefined,
    toObject: () => ({ ...Object.fromEntries(globals), ...Object.fromEntries(collection), ...Object.fromEntries(env), ...data, ...Object.fromEntries(local) }),
  };
  // pm.iterationData: the current row of the data file, read-only. Empty outside a data-driven run.
  const iterationData = { get: (k: unknown) => (hasData(k) ? data[String(k)] : undefined), has: hasData, toObject: () => ({ ...data }) };
  // pm.cookies: what this request's address is sent. Read-only; an empty jar where the platform keeps cookies itself.
  const jar = new Map(Object.entries(ctx.cookies ?? {}));
  const cookiesApi = {
    get: (name: unknown) => jar.get(String(name)),
    has: (name: unknown) => jar.has(String(name)),
    toObject: () => Object.fromEntries(jar),
    jar: () => fail("pm.cookies.jar is not supported yet"),
  };
  let next: string | null | undefined;
  const setNextRequest = (name: unknown) => {
    next = typeof name === "string" && name ? name : null;
  };

  function changes(before: Map<string, string>, now: Map<string, unknown>): VarChanges {
    const set: Record<string, string> = {};
    for (const [k, v] of now) if (before.get(k) !== asText(v)) set[k] = asText(v);
    return { set, unset: [...before.keys()].filter((k) => !now.has(k)) };
  }

  // ---- request ----
  let url = parseUrl(ctx.request.url);
  const request = {
    method: ctx.request.method,
    headers: new PairList(parseVars(ctx.request.headers).map(([key, value]) => ({ key, value })), true, same, same),
    body: { mode: ctx.request.bodyType === "none" ? undefined : "raw", raw: ctx.request.body } as { mode?: string; raw?: unknown } | undefined,
    get url() {
      return url;
    },
    set url(v: unknown) {
      url = parseUrl(String(v));
    },
  };

  // ---- tests and pm.sendRequest ----
  const tests: TestResult[] = [];
  const pending: Promise<unknown>[] = [];
  const errors: string[] = [];
  const test = (name: unknown, fn?: (done?: (err?: unknown) => void) => unknown) => {
    const slot: TestResult = { name: String(name), passed: false };
    tests.push(slot); // reserved now so the order is the order of the calls, even for async tests
    pending.push(
      (async () => {
        try {
          if (fn && fn.length >= 1) await new Promise<void>((resolve, reject) => fn((err) => (err ? reject(err) : resolve())));
          else if (fn) await fn();
          slot.passed = true;
        } catch (e) {
          slot.error = msg(e);
        }
      })(),
    );
  };
  const sendRequest = (input: unknown, cb?: (err: Error | null, res?: unknown) => void) => {
    const p = (async () => makeResponse(await host.sendRequest(toHostRequest(input))))();
    const guarded = cb
      ? p.then(
          (res) => {
            try {
              cb(null, res);
            } catch (e) {
              errors.push(msg(e));
            }
          },
          (err) => {
            try {
              cb(err instanceof Error ? err : new Error(String(err)));
            } catch (e) {
              errors.push(msg(e));
            }
          },
        )
      : p;
    pending.push(guarded.then(() => undefined, () => undefined)); // a rejection is the script's to handle; this only waits
    return guarded;
  };

  /** Another saved request of this collection, run with its own scripts; what it sets is seen here afterwards. */
  const runRequest = (name: unknown) => {
    const p = (async () => {
      const changed = () => ({ env: changes(initial, env), collection: changes(initialCollection, collection), globals: changes(initialGlobals, globals) });
      const res = await host.sendRequest({ method: "GET", url: "", headers: [], body: null, saved: { name: String(name), changes: changed() } });
      const { vars } = res as ScriptResponseData & { vars?: string };
      if (vars !== undefined) {
        const now = splitScopes(vars);
        const scopes = [
          [env, initial, now.env],
          [collection, initialCollection, now.folders.map((f) => f.text).join("\n")],
          [globals, initialGlobals, now.globals],
        ] as const;
        // `vars` holds this script's changes and the other request's, so it becomes where this script stands.
        for (const [map, before, text] of scopes) {
          map.clear();
          before.clear();
          for (const [k, v] of firsts(text)) (map.set(k, v), before.set(k, v));
        }
      }
      return makeResponse(res);
    })();
    pending.push(p.then(() => undefined, () => undefined));
    return p;
  };

  const pmApi: Record<string, unknown> = {
    environment: envApi,
    globals: globalsApi,
    collectionVariables: collectionApi,
    variables,
    request,
    response: ctx.kind === "test" && ctx.response ? makeResponse(ctx.response) : undefined,
    info: { eventName: ctx.kind, requestName: ctx.requestName, iteration: ctx.iteration ?? 0, iterationCount: ctx.iterationCount ?? 1 },
    iterationData,
    cookies: cookiesApi,
    execution: { setNextRequest, runRequest },
    test,
    expect: chai.expect,
    sendRequest,
  };
  // A clear message beats "undefined is not a function" for the parts of pm that don't exist here yet.
  const pm = new Proxy(pmApi, {
    get: (target, key, receiver) =>
      typeof key === "symbol" || key === "then" || key in target
        ? Reflect.get(target, key, receiver)
        : fail(`pm.${key} is not supported yet`),
  });
  // Old-style `postman.*` calls found in older collections.
  const postman = {
    setEnvironmentVariable: envApi.set,
    getEnvironmentVariable: envApi.get,
    clearEnvironmentVariable: envApi.unset,
    setGlobalVariable: globalsApi.set,
    getGlobalVariable: globalsApi.get,
    clearGlobalVariable: globalsApi.unset,
    setNextRequest, // only has an effect in a collection run
  };

  const modules: Record<string, unknown> = { lodash: _, "crypto-js": CryptoJS, uuid, chai, ajv: Ajv, cheerio, moment, xml2js };
  const requireModule = (name: string) => {
    if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
    throw new Error(`Cannot find module '${name}'. Available here: ${Object.keys(modules).join(", ")}`);
  };

  // ---- names older scripts use ----
  const legacyTests: Record<string, unknown> = {}; // tests["name"] = true or false
  const responseBody = ctx.kind === "test" ? ctx.response?.body : undefined;
  // The options Postman gives xml2js, so a parsed document has the same shape.
  const xml2Json = (xml: unknown) => {
    let out: unknown;
    xml2js.parseString(String(xml), { explicitArray: false, async: false, trim: true, mergeAttrs: false }, (_err: unknown, result: unknown) => (out = result));
    return out;
  };
  const legacy = { tests: legacyTests, responseBody, data: { ...data }, xml2Json };

  // ---- run ----
  let error = "";
  try {
    // The block lets a script declare `const _ = require("lodash")` over the names it is already given.
    // No "use strict": Postman scripts are sloppy-mode and often assign to undeclared variables.
    const fn = new AsyncFunction("pm", "postman", "console", "require", "_", "CryptoJS", ...Object.keys(legacy), ...HIDDEN_GLOBALS, `{\n${source}\n}`);
    await fn(pm, postman, consoleApi, requireModule, _, CryptoJS, ...Object.values(legacy), ...HIDDEN_GLOBALS.map(() => undefined));
  } catch (e) {
    error = msg(e);
  }
  // Tests and requests started by the script (and by their callbacks) must finish before the result is read.
  while (pending.length) await Promise.all(pending.splice(0));
  if (!error && errors.length) error = errors[0];
  for (const [name, passed] of Object.entries(legacyTests)) tests.push({ name, passed: !!passed });

  const body = String(request.body?.raw ?? "");
  return {
    error,
    tests,
    logs,
    request:
      ctx.kind === "test"
        ? ctx.request
        : {
            method: String(request.method).toUpperCase(),
            url: url.toString(),
            headers: request.headers.dirty ? request.headers.items.map((x) => `${x.key}: ${oneLine(x.value)}`).join("\n") : ctx.request.headers,
            bodyType: ctx.request.bodyType === "none" && body ? "text" : ctx.request.bodyType,
            body,
          },
    env: changes(initial, env),
    collection: changes(initialCollection, collection),
    globals: changes(initialGlobals, globals),
    local: Object.fromEntries([...local].map(([k, v]) => [k, asText(v)])),
    next,
  };
}
