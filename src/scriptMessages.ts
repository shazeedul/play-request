import type { HostRequest, ScriptContext, ScriptResult } from "./scriptCore.ts";

// Scripts run next to code that can post any message it likes, so what comes back from the worker is checked here
// before the app trusts it.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const goodName = (k: string) => k.trim() !== "" && !/[:\r\n]/.test(k);
const strings = (v: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(isObj(v) ? v : {}).filter(([k]) => goodName(k)).map(([k, x]) => [k, String(x)]));

const changes = (v: unknown) => (isObj(v) ? { set: strings(v.set), unset: list(v.unset).map(String).filter(goodName) } : { set: {}, unset: [] });

/** The result a worker reported, with every field forced to the expected type; null if it isn't a result at all. */
export function cleanResult(r: unknown, ctx: ScriptContext): ScriptResult | null {
  if (!isObj(r) || !isObj(r.request) || !isObj(r.env)) return null;
  const q = r.request;
  const type = String(q.bodyType);
  return {
    error: typeof r.error === "string" ? r.error : "",
    tests: list(r.tests).filter(isObj).map((t) => ({ name: String(t.name), passed: t.passed === true, ...(typeof t.error === "string" ? { error: t.error } : {}) })),
    logs: list(r.logs).filter(isObj).map((l) => ({ level: String(l.level), text: String(l.text) })),
    // A test script can't change the request, whatever the worker says.
    request:
      ctx.kind === "test"
        ? ctx.request
        : {
            method: String(q.method).trim().toUpperCase() || ctx.request.method,
            url: String(q.url),
            headers: String(q.headers),
            bodyType: ["none", "json", "text"].includes(type) ? type : ctx.request.bodyType,
            body: String(q.body),
          },
    env: changes(r.env),
    collection: changes(r.collection),
    globals: changes(r.globals),
    local: strings(r.local),
    next: r.next === null ? null : typeof r.next === "string" ? r.next : undefined,
  };
}

/** A pm.sendRequest from the worker, or null if it is malformed. */
export function cleanHostRequest(r: unknown): HostRequest | null {
  if (!isObj(r) || typeof r.method !== "string" || typeof r.url !== "string") return null;
  if (r.body !== null && typeof r.body !== "string") return null;
  const headers = list(r.headers);
  if (!headers.every((h) => Array.isArray(h) && h.length === 2 && typeof h[0] === "string" && typeof h[1] === "string")) return null;
  const base = { method: r.method, url: r.url, headers: headers as [string, string][], body: r.body };
  if (r.saved === undefined) return base;
  const s = r.saved;
  if (!isObj(s) || typeof s.name !== "string" || !isObj(s.changes)) return null;
  const c = s.changes;
  const change = (v: unknown) => (isObj(v) ? { set: strings(v.set), unset: list(v.unset).filter((k): k is string => typeof k === "string") } : { set: {}, unset: [] });
  return { ...base, saved: { name: s.name, changes: { env: change(c.env), collection: change(c.collection), globals: change(c.globals) } } };
}
