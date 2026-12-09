import { execute, type HostRequest, type ScriptResponseData } from "./scriptCore.ts";

// Runs in a Web Worker: no DOM, no storage and no Tauri access. The only way out is the "send" message that
// pm.sendRequest uses, and the main thread decides what to do with it.
const worker = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };
const waiting = new Map<number, { resolve: (r: ScriptResponseData) => void; reject: (e: Error) => void }>();
let nextId = 0;

worker.onmessage = async (e) => {
  const m = e.data;
  if (m?.type === "run") {
    const sendRequest = (req: HostRequest) =>
      new Promise<ScriptResponseData>((resolve, reject) => {
        const id = ++nextId;
        waiting.set(id, { resolve, reject });
        worker.postMessage({ type: "send", id, req });
      });
    worker.postMessage({ type: "done", result: await execute(m.source, m.ctx, { sendRequest }) });
  } else if (m?.type === "sent") {
    const call = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error !== undefined) call?.reject(new Error(String(m.error)));
    else call?.resolve(m.res);
  }
};
