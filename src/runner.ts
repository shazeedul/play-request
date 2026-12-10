import { isBodyType } from "./bodyTypes.ts";
import type { DataRow } from "./data.ts";
import { cachedLoader, resolveAuth, type FolderLoader } from "./inherit.ts";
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
  };
}

export type RunOptions = {
  /** How many times to run the whole list. With a data file it is at most the number of rows (one row per iteration). */
  iterations: number;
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
  load: (name: string) => Promise<unknown>;
  /** The environment text the run starts with. */
  vars: string;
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
  /** Called with the new environment text whenever a request's scripts changed it. */
  onVars: (vars: string) => void;
  shouldStop: () => boolean;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  maxJumps?: number;
}): Promise<{ vars: string; endedBy: "done" | "stopped" | "failure" }> {
  const { names, options } = a;
  const now = a.now ?? Date.now;
  const rows = options.data;
  const total = rows.length ? Math.min(Math.max(1, options.iterations), rows.length) : Math.max(1, options.iterations);
  const maxJumps = a.maxJumps ?? MAX_JUMPS;
  const folders = cachedLoader(a.loadFolder ?? (async () => "")); // each folder is read once for the whole run
  const failed = (iteration: number, name: string, error: string): Step => ({ iteration, name, ok: false, res: null, error, out: { tests: [], logs: [], error: "" }, ms: 0 });
  let vars = a.vars;

  for (let it = 0; it < total; it++) {
    const data = rows[it] ?? {};
    let i = 0;
    let jumps = 0;
    while (i < names.length) {
      if (a.shouldStop()) return { vars, endedBy: "stopped" };
      const name = names[i];
      const started = now();
      let step: Step;
      let next: string | null | undefined;
      try {
        const req = normalizeRequest(await a.load(name));
        const inherited = await resolveAuth(req.auth, name, folders);
        const auth = await a.authFor(inherited.auth, vars);
        const r = await sendWithScripts({
          name,
          request: { method: req.method, url: req.url, headers: req.headers, bodyType: req.bodyType, body: req.body, auth, settings: req.settings },
          preScript: req.preScript,
          testScript: req.testScript,
          vars,
          data,
          iteration: it,
          iterationCount: total,
          send: a.send,
          run: a.run,
          digestHidden: a.digestHidden,
        });
        if (r.vars !== vars) {
          vars = r.vars;
          a.onVars(vars);
        }
        next = r.next;
        step = { iteration: it + 1, name, ok: !r.error && !r.out.error && r.out.tests.every((t) => t.passed), res: r.res, error: r.error, out: r.out, ms: now() - started };
      } catch (err) {
        step = { ...failed(it + 1, name, err instanceof Error ? err.message : String(err)), ms: now() - started };
      }
      a.onStep(step);
      if (!step.ok && options.stopOnFailure) return { vars, endedBy: "failure" };

      // Flow control: null ends this iteration; a name jumps to that request.
      let target = i + 1;
      if (next === null) target = names.length;
      else if (typeof next === "string") {
        const found = findRequest(names, next);
        if (found < 0) {
          a.onStep(failed(it + 1, name, `setNextRequest("${next}"): no request with that name is in this run.`));
          if (options.stopOnFailure) return { vars, endedBy: "failure" };
          target = names.length;
        } else if (++jumps > maxJumps) {
          a.onStep(failed(it + 1, name, `setNextRequest jumped ${maxJumps} times in one iteration, so the run was stopped (an endless loop?).`));
          return { vars, endedBy: "failure" };
        } else target = found;
      }
      i = target;
      if (options.delayMs > 0 && (i < names.length || it < total - 1)) await a.sleep(options.delayMs);
    }
  }
  return { vars, endedBy: "done" };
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
