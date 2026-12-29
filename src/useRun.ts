import { useRef, useState } from "react";
import { host } from "./host";
import { authForSend } from "./oauthFlow";
import { runCollection, type RunOptions, type Step } from "./runner";
import { runInWorker, scriptSend } from "./scripting";
import type { ScopeChanges } from "./scopes";
import { loggedSend, scriptLines, type ConsoleLine } from "./consoleLog";
import { folderName } from "./Collections";
import { withLocals } from "./vars";

/** A run of a collection, from the first request to the end (or the error that stopped it). */
export type RunState = {
  root: string;
  /** The requests in run order. */
  names: string[];
  steps: Step[];
  running: boolean;
  /** Null while it goes on, and when it could not start (then `error` says why). */
  endedBy: "done" | "stopped" | "failure" | null;
  took: number;
  /** Rounds of the list (at most the number of data rows, when there is a data file), and the rows. */
  iterations: number;
  rows: number;
  error: string;
};

// A run can be long; keep what is shown for each request bounded.
const KEEP_BODY = 64 * 1024;

export const DEFAULT_RUN: RunOptions = { iterations: 1, delayMs: 0, stopOnFailure: false, data: [] };

/**
 * The one run the app has at a time. It lives here, above the runner panel and the run bar, so the bar keeps showing
 * (and can stop) a run started from the panel or the command bar, and closing the panel does not end it.
 */
export function useRun(commitVars: (root: string, changes: ScopeChanges) => void, onLog?: (lines: ConsoleLine[]) => void) {
  const [run, setRun] = useState<RunState | null>(null);
  const stopping = useRef(false);
  const busy = useRef(false);

  async function start(root: string, names: string[], vars: string, globals: string, options: RunOptions) {
    if (busy.current) return;
    busy.current = true;
    stopping.current = false;
    const t0 = Date.now();
    const rows = options.data.length;
    const wanted = Math.max(1, options.iterations || 1);
    setRun({ root, names, steps: [], running: true, endedBy: null, took: 0, iterations: rows ? Math.min(wanted, rows) : wanted, rows, error: "" });
    try {
      const result = await runCollection({
        names,
        all: () => host.listRequests(root),
        load: async (name) => JSON.parse(await host.loadRequest(root, name)),
        vars,
        globals,
        options,
        send: loggedSend((payload) => host.send(payload), `Run: ${folderName(root)}`, (line) => onLog?.([line])),
        run: (source, ctx, saved) => runInWorker(source, ctx, (req) => (req.saved && saved ? saved(req) : scriptSend(req, withLocals(ctx.vars, ctx.local)))),
        authFor: authForSend,
        loadFolder: (folder) => host.loadFolder(root, folder),
        digestHidden: host.platform.web && !host.platform.engine,
        onStep: (step) => {
          if (step.out.logs.length) onLog?.(scriptLines(step.out.logs, `Run: ${step.name}`));
          setRun((r) => r && { ...r, steps: [...r.steps, step.res ? { ...step, res: { ...step.res, body: step.res.body.slice(0, KEEP_BODY) } } : step] });
        },
        onVars: (changes) => commitVars(root, changes),
        shouldStop: () => stopping.current,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      setRun((r) => r && { ...r, endedBy: result.endedBy });
    } catch (err) {
      setRun((r) => r && { ...r, error: String(err) });
    } finally {
      busy.current = false;
      setRun((r) => r && { ...r, running: false, took: Date.now() - t0 });
    }
  }

  return {
    run,
    start,
    stop: () => {
      stopping.current = true;
    },
    clear: () => setRun(null),
  };
}
