import type { ScriptContext, ScriptResponseData, ScriptResult, TestResult, LogLine } from "./scriptCore.ts";
import { sendDigest } from "./digest.ts";
import { sendNtlm } from "./ntlm.ts";
import type { RunSaved } from "./runSaved.ts";
import type { HostRequest } from "./scriptCore.ts";
import { sendFollowing } from "./redirects.ts";
import { cookiesFor } from "./cookieJar.ts";
import { fillAll } from "./dynamic.ts";
import { fillPath } from "./url.ts";
import { describeFolder, type FolderScript } from "./inherit.ts";
import type { RequestSettings } from "./settings.ts";
import { applyScopeChanges } from "./scopes.ts";
import { withLocals } from "./vars.ts";

export type ScriptOutput = { tests: TestResult[]; logs: LogLine[]; error: string };
export type RunScript = (source: string, ctx: ScriptContext, saved?: (req: HostRequest) => Promise<ScriptResponseData>) => Promise<ScriptResult>;
type Fields = { method: string; url: string; headers: string; bodyType: string; body: string };
/** How the request is sent. Scripts don't see it (they work on `Fields`); it goes to `send` as it was. */
type Settings = { settings?: Partial<RequestSettings> };

/**
 * Send with scripts: the pre-request script may change this send's request and the environment, the response then goes
 * to the test script. Returns the environment text as it should be saved afterwards.
 */
export async function sendWithScripts(a: {
  name: string;
  /** `pathVars` are the values of the URL's `:name` segments. */
  request: Fields & Settings & { auth: unknown; pathVars?: Record<string, string> };
  preScript: string;
  testScript: string;
  /** The collection's and folders' scripts, outermost first: each runs before the request's own of the same kind. */
  around?: FolderScript[];
  /** The active environment's text. */
  vars: string;
  /** In a collection run: this iteration's data row and position. */
  data?: Record<string, string>;
  iteration?: number;
  iterationCount?: number;
  send: (payload: Fields & Settings & { auth: unknown; vars: string }) => Promise<ScriptResponseData>;
  run: RunScript;
  /** This platform can't show the server's Digest challenge (a browser that isn't connected to the local agent). */
  digestHidden?: boolean;
  /** Runs a saved request for `pm.execution.runRequest` (runSaved.ts); absent where there is no collection to take it from. */
  runSaved?: RunSaved;
  /** How many requests deep `runRequest` already is. */
  depth?: number;
}): Promise<{ res: ScriptResponseData | null; error: string; out: ScriptOutput; vars: string; next?: string | null }> {
  const out: ScriptOutput = { tests: [], logs: [], error: "" };
  const { auth, settings, pathVars, ...first } = a.request;
  let fields: Fields = first;
  let vars = a.vars;
  let local: Record<string, string> = {};
  let next: string | null | undefined;
  const data = a.data ?? {};

  const runScript = async (kind: ScriptContext["kind"], source: string, label: string, response?: ScriptResponseData) => {
    const saved = async (req: HostRequest) => {
      if (!a.runSaved) throw new Error("pm.execution.runRequest needs the request to be saved in a collection.");
      const res = await a.runSaved(req, vars, out, (a.depth ?? 0) + 1);
      vars = res.vars; // kept even if this script fails afterwards
      return res;
    };
    // What `pm.cookies` sees: only what this address would be sent. The first of a name wins (the most specific path).
    const jar = cookiesFor(fillPath(fields.url, pathVars), withLocals(vars, { ...data, ...local }));
    const cookies = Object.fromEntries(jar.reverse().map((c) => [c.name, c.value]));
    const r = await a.run(source, { kind, requestName: a.name, request: fields, vars, local, response, cookies, data, iteration: a.iteration, iterationCount: a.iterationCount }, saved);
    out.tests.push(...r.tests);
    out.logs.push(...r.logs);
    vars = applyScopeChanges(vars, r); // each scope's changes to its own; kept even if the script failed afterwards
    local = r.local;
    if (r.next !== undefined) next = r.next;
    if (r.error) out.error ||= `${label}: ${r.error}`;
    return r;
  };

  // Each script runs by itself, as in Postman, so two can declare the same name.
  const scripts = (key: "preScript" | "testScript", label: string) =>
    [
      ...(a.around ?? []).map((f) => ({ source: f[key] ?? "", label: `${label} of ${describeFolder(f.folder)}` })),
      { source: a[key], label },
    ].filter((s) => s.source.trim());

  for (const s of scripts("preScript", "Pre-request script")) {
    const r = await runScript("prerequest", s.source, s.label);
    if (r.error) return { res: null, error: "", out, vars, next }; // a broken pre-request script means nothing is sent
    fields = r.request;
  }

  let res: ScriptResponseData;
  try {
    // {{$guid}} and the like are filled in last, so scripts see them as typed; the environment text is filled too, so a
    // variable whose value is {{$randomUUID}} works.
    const payload = fillAll({ ...fields, url: fillPath(fields.url, pathVars), auth, ...(settings ? { settings } : {}), vars: withLocals(vars, { ...data, ...local }) });
    const hop = (p: typeof payload) => sendFollowing(a.send, p, !a.digestHidden); // cookies, signing and redirects
    // Digest and NTLM are a second send when the server asks; anything else is one.
    const ntlm = (auth as { type?: string } | null)?.type === "ntlm";
    res = await (ntlm ? sendNtlm : sendDigest)(hop, payload, a.digestHidden);
  } catch (err) {
    return { res: null, error: err instanceof Error ? err.message : String(err), out, vars, next }; // the engine rejects with text; Digest and NTLM throw Errors
  }

  for (const s of scripts("testScript", "Test script")) await runScript("test", s.source, s.label, res);
  return { res, error: "", out, vars, next };
}
