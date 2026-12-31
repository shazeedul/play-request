import { isBodyType } from "./bodyTypes.ts";
import type { DataRow } from "./data.ts";
import { runSaved } from "./runSaved.ts";
import { cachedLoader, foldersAbove, parseFolder, folderScripts, resolveAuth, type FolderLoader } from "./inherit.ts";
import { scopeChanges, scopedVars, splitScopes, type ScopeChanges } from "./scopes.ts";
import { sendWithScripts, type RunScript, type ScriptOutput } from "./pipeline.ts";
import type { ScriptResponseData } from "./scriptCore.ts";
import { cleanSettings, type RequestSettings } from "./settings.ts";

/** A saved request, with every field present and the right type (a hand-edited file may lack some). */
export type RunRequest = {
  method: string;
  url: string;
  headers: string;
  bodyType: string;
  body: string;
  auth: unknown;
  settings: RequestSettings;
  preScript: string;
  testScript: string;
  pathVars?: Record<string, string>;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function normalizeRequest(file: unknown): RunRequest {
  const f = (typeof file === "object" && file !== null ? file : {}) as Record<string, unknown>;
  const bodyType = str(f.bodyType);
  return {
    method: str(f.method) || "GET",
    url: str(f.url),
    headers: str(f.headers),
    bodyType: isBodyType(bodyType) ? bodyType : "none",
    body: str(f.body),
    auth: typeof f.auth === "object" && f.auth !== null ? f.auth : { type: "none" },
    settings: cleanSettings(f.settings),
    preScript: str(f.preScript),
    testScript: str(f.testScript),
    ...(f.pathVars && typeof f.pathVars === "object" ? { pathVars: f.pathVars as Record<string, string> } : {}),
  };
}

export type RunOptions = {
  /** How many times to run the whole list; left out, see `iterationTotal`. */
  iterations?: number;
  delayMs: number;
  stopOnFailure: boolean;
  data: DataRow[];
};

/** One request run in one iteration. */
export type Step = {
  /** 1-based. */
  iteration: number;
  name: string;
  /** No send error, no script error, every test passed. (An HTTP 404 on its own is not a failure; a test decides that.) */
  ok: boolean;
  res: ScriptResponseData | null;
  /** Why it couldn't run or send: file unreadable, auth failed, connection refused... Script problems are in `out`. */
  error: string;
  out: ScriptOutput;
  ms: number;
};

export const MAX_JUMPS = 1000;

/**
 * How many times a run goes through the list. Not set: once per data row, or once without a data file. With a data file
 * it is at most the number of rows (one row per iteration).
 */
export function iterationTotal(wanted: number | undefined, rows: number): number {
  const n = Math.max(1, wanted ?? rows);
  return rows ? Math.min(n, rows) : n;
}

/** What stays selected when the list of requests is read again (`known`: the list before, null on the first reading). */
export function keepSelection(known: string[] | null, selected: Set<string>, list: string[]): Set<string> {
  return new Set(list.filter((n) => selected.has(n) || !known?.includes(n)));
}

/** The position of the request `setNextRequest` names: its full name, else the one whose last part matches. */
export function findRequest(names: string[], wanted: string): number {
  const exact = names.indexOf(wanted);
  return exact >= 0 ? exact : names.findIndex((n) => n.split("/").pop() === wanted);
}

/**
 * Runs the requests in order, once per iteration. Each goes through the same pipeline as the Send button, with the
 * environment carried from one to the next. Everything that touches the outside (files, network, scripts, time) is
 * passed in, so this is the whole run logic and nothing else.
 */
export async function runCollection(a: {
  /** Requests in run order. */
  names: string[];
  /** Every request of the collection, for `pm.execution.runRequest`, when `names` is only a part of it. */
  all?: () => Promise<string[]>;
  load: (name: string) => Promise<unknown>;
  /** The environment text the run starts with. */
  vars: string;
  /** The globals the run starts with (below the folders' and collection's variables, which come from `loadFolder`). */
  globals?: string;
  options: RunOptions;
  send: Parameters<typeof sendWithScripts>[0]["send"];
  run: RunScript;
  /** Turns a request's auth into what is sent (an OAuth 2.0 setting into a token). May throw. */
  authFor: (auth: unknown, vars: string) => Promise<unknown>;
  /** Reads a folder's settings file (`""` is the collection itself; `""` back when it has none), for requests that inherit their auth. */
  loadFolder?: FolderLoader;
  /** This platform can't show the server's Digest challenge (see `sendWithScripts`). */
  digestHidden?: boolean;
  onStep: (step: Step) => void;
  /** Called whenever a request's scripts changed variables, with what changed: the environment, the globals, a folder's (or the collection's) variables. */
  onVars: (changes: ScopeChanges) => void;
  shouldStop: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  maxJumps?: number;
}): Promise<{ vars: string; globals: string; endedBy: "done" | "stopped" | "failure" }> {
  const { names, options } = a;
  const now = a.now ?? Date.now;
  const rows = options.data;
  const total = iterationTotal(options.iterations, rows.length);
  const maxJumps = a.maxJumps ?? MAX_JUMPS;
  const folders = cachedLoader(a.loadFolder ?? (async () => "")); // each folder is read once for the whole run
  const failed = (iteration: number, name: string, error: string): Step => ({ iteration, name, ok: false, res: null, error, out: { tests: [], logs: [], error: "" }, ms: 0 });
  // The variables as this run has them: scripts change them as it goes, and each request sees what the ones before it left.
  let env = a.vars;
  let globals = a.globals ?? "";
  const chunks = new Map<string, string>(); // a folder's variables ("" is the collection's own), read once, then kept here
  const chainOf = async (name: string) => {
    for (const f of foldersAbove(name)) if (!chunks.has(f)) chunks.set(f, parseFolder(await folders(f), f).variables ?? "");
    return foldersAbove(name).map((folder) => ({ folder, text: chunks.get(folder)! }));
  };
  const result = (endedBy: "done" | "stopped" | "failure") => ({ vars: env, globals, endedBy });

  for (let it = 0; it < total; it++) {
    const data = rows[it] ?? {};
    let i = 0;
    let jumps = 0;
    while (i < names.length) {
      if (a.shouldStop()) return result("stopped");
      const name = names[i];
      const started = now();
      let step: Step;
      let next: string | null | undefined;
      try {
        const req = normalizeRequest(await a.load(name));
        const vars = scopedVars({ env, folders: await chainOf(name), globals });
        const inherited = await resolveAuth(req.auth, name, folders);
        const auth = await a.authFor(inherited.auth, vars);
        const r = await sendWithScripts({
          name,
          request: { method: req.method, url: req.url, headers: req.headers, bodyType: req.bodyType, body: req.body, auth, settings: req.settings, pathVars: req.pathVars },
          preScript: req.preScript,
          testScript: req.testScript,
          around: await folderScripts(name, folders),
          vars,
          data,
          iteration: it,
          iterationCount: total,
          send: a.send,
          run: a.run,
          digestHidden: a.digestHidden,
          runSaved: runSaved({ names: a.all ?? (async () => names), load: a.load, loadFolder: folders, authFor: a.authFor, send: a.send, run: a.run, digestHidden: a.digestHidden }),
        });
        if (r.vars !== vars) {
          const after = splitScopes(r.vars);
          env = after.env;
          globals = after.globals;
          for (const f of after.folders) chunks.set(f.folder, f.text);
          a.onVars(scopeChanges(vars, r.vars));
        }
        next = r.next;
        step = { iteration: it + 1, name, ok: !r.error && !r.out.error && r.out.tests.every((t) => t.passed), res: r.res, error: r.error, out: r.out, ms: now() - started };
      } catch (err) {
        step = { ...failed(it + 1, name, err instanceof Error ? err.message : String(err)), ms: now() - started };
      }
      a.onStep(step);
      if (!step.ok && options.stopOnFailure) return result("failure");

      // Flow control: null ends this iteration; a name jumps to that request.
      let target = i + 1;
      if (next === null) target = names.length;
      else if (typeof next === "string") {
        const found = findRequest(names, next);
        if (found < 0) {
          a.onStep(failed(it + 1, name, `setNextRequest("${next}"): no request with that name is in this run.`));
          if (options.stopOnFailure) return result("failure");
          target = names.length;
        } else if (++jumps > maxJumps) {
          a.onStep(failed(it + 1, name, `setNextRequest jumped ${maxJumps} times in one iteration, so the run was stopped (an endless loop?).`));
          return result("failure");
        } else target = found;
      }
      i = target;
      if (options.delayMs > 0 && (i < names.length || it < total - 1)) await a.sleep(options.delayMs);
    }
  }
  return result("done");
}

export type Summary = { requests: number; failedRequests: number; tests: number; failedTests: number };

export function summarize(steps: Step[]): Summary {
  return {
    requests: steps.length,
    failedRequests: steps.filter((s) => !s.ok).length,
    tests: steps.reduce((n, s) => n + s.out.tests.length, 0),
    failedTests: steps.reduce((n, s) => n + s.out.tests.filter((t) => !t.passed).length, 0),
  };
}

/** What stopped a request or one of its scripts from working, as opposed to a test that ran and failed. */
export const errorsOf = (steps: Step[]) =>
  steps.flatMap((s) => [s.error, s.out.error].filter(Boolean).map((error) => ({ iteration: s.iteration, name: s.name, error })));

/** The results as plain data for copying out: no response bodies, which can be large and hold secrets. */
export function resultsJson(steps: Step[]) {
  return {
    summary: summarize(steps),
    steps: steps.map((s) => ({
      iteration: s.iteration,
      request: s.name,
      ok: s.ok,
      status: s.res?.status ?? null,
      statusText: s.res?.statusText ?? null,
      ms: s.ms,
      error: s.error || undefined,
      scriptError: s.out.error || undefined,
      tests: s.out.tests,
      console: s.out.logs,
    })),
  };
}
