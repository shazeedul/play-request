import { STATUS_CODES } from "node:http";
import { prepareRequest, type Payload } from "../src/request.ts";
import type { ScriptResponseData } from "../src/scriptCore.ts";

const TIMEOUT_MS = 30_000; // like the desktop app: fixed for now

/** "fetch failed" hides the cause, so join the whole chain: "fetch failed: connect ECONNREFUSED 127.0.0.1:9". */
export function errorChain(e: unknown): string {
  const parts: string[] = [];
  for (let cur: unknown = e; cur instanceof Error && parts.length < 6; cur = (cur as { cause?: unknown }).cause) parts.push(cur.message);
  return [...new Set(parts)].join(": ");
}

/** The same job as the `send` command in the desktop app, with Node's fetch as the engine. */
export async function send(payload: Payload): Promise<ScriptResponseData> {
  const p = prepareRequest(payload);
  const started = Date.now();
  try {
    const res = await fetch(p.url, { method: p.method, headers: p.headers, body: p.body ?? undefined, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => k !== "set-cookie" && headers.push([k, v]));
    for (const cookie of res.headers.getSetCookie()) headers.push(["set-cookie", cookie]);
    return {
      status: res.status,
      statusText: STATUS_CODES[res.status] ?? "", // the standard reason, as the desktop app shows it
      headers,
      body: new TextDecoder().decode(bytes),
      size: bytes.length,
      ms: Date.now() - started,
    };
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") throw new Error(`The request took longer than ${TIMEOUT_MS / 1000} seconds.`);
    throw new Error(errorChain(e));
  }
}
