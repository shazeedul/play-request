import { sendFollowing } from "../src/redirects.ts";
import { Worker } from "node:worker_threads";
import type { Payload } from "../src/request.ts";
import { scriptPayload } from "../src/request.ts";
import { cleanHostRequest, cleanResult } from "../src/scriptMessages.ts";
import type { HostRequest, ScriptContext, ScriptResponseData, ScriptResult } from "../src/scriptCore.ts";
import { withLocals } from "../src/vars.ts";

const TIMEOUT_MS = 30_000;
// This file as it is written, or bundled for the desktop installers (vite.cli.config.ts).
const WORKER = import.meta.url.endsWith(".ts") ? "./script.worker.ts" : "./script.worker.mjs";

const failed = (ctx: ScriptContext, error: string): ScriptResult => ({
  error, tests: [], logs: [], request: ctx.request, env: { set: {}, unset: [] }, local: ctx.local,
});

/**
 * Runs a script in a fresh worker thread: nothing leaks from one script to the next, and a script stuck in an endless
 * loop can be killed. Same message protocol as `runInWorker` in src/scripting.ts, which runs it in a browser worker.
 */
function runInThread(source: string, ctx: ScriptContext, send: (req: HostRequest) => Promise<ScriptResponseData>): Promise<ScriptResult> {
  const worker = new Worker(new URL(WORKER, import.meta.url));
  return new Promise((resolve) => {
    let over = false;
    const finish = (result: ScriptResult) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish(failed(ctx, `The script ran for more than ${TIMEOUT_MS / 1000} seconds and was stopped.`)), TIMEOUT_MS);
    worker.on("error", (e: Error) => finish(failed(ctx, e.message || "The script worker crashed.")));
    worker.on("exit", () => finish(failed(ctx, "The script worker stopped before it finished.")));
    worker.on("message", async (m) => {
      if (m?.type === "done") finish(cleanResult(m.result, ctx) ?? failed(ctx, "The script returned an unreadable result."));
      else if (m?.type === "send") {
        const req = cleanHostRequest(m.req);
        try {
          if (!req) throw new Error("pm.sendRequest was given something that isn't a request.");
          worker.postMessage({ type: "sent", id: m.id, res: await send(req) });
        } catch (err) {
          worker.postMessage({ type: "sent", id: m.id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    });
    worker.postMessage({ type: "run", source, ctx });
  });
}

/** The `run` the collection runner takes: pm.sendRequest goes through the same send as a request, with this script's variables. */
export function makeRun(send: (p: Payload) => Promise<ScriptResponseData>) {
  return (source: string, ctx: ScriptContext, saved?: (req: HostRequest) => Promise<ScriptResponseData>): Promise<ScriptResult> =>
    runInThread(source, ctx, (req) => (req.saved && saved ? saved(req) : sendFollowing(send, scriptPayload(req, withLocals(ctx.vars, ctx.local)), true)));
}
