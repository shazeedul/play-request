// `pm.execution.runRequest("name")`: a script runs another saved request, with that request's own scripts and auth.
import { folderScripts, resolveAuth, type FolderLoader } from "./inherit.ts";
import { sendWithScripts, type RunScript, type ScriptOutput } from "./pipeline.ts";
import { applyScopeChanges } from "./scopes.ts";
import { findRequest, normalizeRequest } from "./runner.ts";
import type { HostRequest, ScriptResponseData } from "./scriptCore.ts";

/** How deep requests may run one another, so two that call each other stop. */
const MAX_DEPTH = 3;

export type SavedContext = {
  /** Every request of the collection, and how to read one and its folders. */
  names: () => Promise<string[]>;
  load: (name: string) => Promise<unknown>;
  loadFolder: FolderLoader;
  authFor: (auth: unknown, vars: string) => Promise<unknown>;
  send: Parameters<typeof sendWithScripts>[0]["send"];
  run: RunScript;
  digestHidden?: boolean;
};

export type RunSaved = (req: HostRequest, vars: string, out: ScriptOutput, depth?: number) => Promise<ScriptResponseData & { vars: string }>;

export const runSaved = (c: SavedContext): RunSaved => async (req, vars, out, depth = 1) => {
  const { name: wanted, changes } = req.saved!;
  if (depth > MAX_DEPTH) throw new Error(`pm.execution.runRequest went ${MAX_DEPTH} requests deep, so it was stopped (do two requests run each other?).`);
  const names = await c.names();
  const found = findRequest(names, wanted);
  if (found < 0) throw new Error(`pm.execution.runRequest: there is no request named "${wanted}" in this collection.`);
  const name = names[found];
  const request = normalizeRequest(await c.load(name));
  const start = applyScopeChanges(vars, changes); // what the calling script has set so far
  const auth = await c.authFor((await resolveAuth(request.auth, name, c.loadFolder)).auth, start);
  const r = await sendWithScripts({
    name,
    request: { method: request.method, url: request.url, headers: request.headers, bodyType: request.bodyType, body: request.body, auth, settings: request.settings, pathVars: request.pathVars },
    preScript: request.preScript,
    testScript: request.testScript,
    around: await folderScripts(name, c.loadFolder),
    vars: start,
    send: c.send,
    run: c.run,
    runSaved: runSaved(c),
    depth,
    digestHidden: c.digestHidden,
  });
  out.tests.push(...r.out.tests);
  out.logs.push(...r.out.logs);
  if (!r.res) throw new Error(`pm.execution.runRequest("${wanted}"): ${r.error || r.out.error}`);
  if (r.out.error) out.error ||= `${name}: ${r.out.error}`;
  return { ...r.res, vars: r.vars };
};
