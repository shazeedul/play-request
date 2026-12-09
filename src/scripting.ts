import { invoke } from "@tauri-apps/api/core";
import { cleanHostRequest, cleanResult } from "./scriptMessages";
import type { HostRequest, ScriptContext, ScriptResponseData, ScriptResult } from "./scriptCore";
import { fillAll } from "./dynamic";
import { oneLine } from "./vars";

const TIMEOUT_MS = 30_000;

const failed = (ctx: ScriptContext, error: string): ScriptResult => ({
  error, tests: [], logs: [], request: ctx.request, env: { set: {}, unset: [] }, local: ctx.local,
});

/** What pm.sendRequest does: send through the same Rust path as the Send button, with this send's variables. */
export function scriptSend(req: HostRequest, vars: string): Promise<ScriptResponseData> {
  return invoke<ScriptResponseData>("send", {
    req: fillAll({
      method: req.method,
      url: req.url,
      headers: req.headers.map(([k, v]) => `${oneLine(k)}: ${oneLine(v)}`).join("\n"),
      bodyType: req.body === null ? "none" : "text",
      body: req.body ?? "",
      vars,
      auth: { type: "none" },
    }),
  });
}

/**
 * Runs a script in a fresh Web Worker. A new worker each time means nothing leaks from one script to the next, and a
 * script stuck in an endless loop can simply be killed.
 */
export function runInWorker(
  source: string,
  ctx: ScriptContext,
  send: (req: HostRequest) => Promise<ScriptResponseData>,
): Promise<ScriptResult> {
  const worker = new Worker(new URL("./script.worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve) => {
    const finish = (result: ScriptResult) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => finish(failed(ctx, `The script ran for more than ${TIMEOUT_MS / 1000} seconds and was stopped.`)), TIMEOUT_MS);
    worker.onerror = (e) => finish(failed(ctx, e.message || "The script worker crashed."));
    worker.onmessage = async (e) => {
      const m = e.data;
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
    };
    worker.postMessage({ type: "run", source, ctx });
  });
}
