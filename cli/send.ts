import { readFileSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { prepareRequest, type Payload, type ReadFile } from "../src/request.ts";
import type { ScriptResponseData } from "../src/scriptCore.ts";
import { cleanSettings } from "../src/settings.ts";
import { exchange, type Via } from "./network.ts";

/** "fetch failed" hides the cause, so join the whole chain: "fetch failed: connect ECONNREFUSED 127.0.0.1:9". */
export function errorChain(e: unknown): string {
  const parts: string[] = [];
  for (let cur: unknown = e; cur instanceof Error && parts.length < 6; cur = (cur as { cause?: unknown }).cause) parts.push(cur.message);
  return [...new Set(parts)].join(": ");
}

/** Files in a request (a multipart file field, a binary body) are read from disk, relative to where the command runs. */
const readFile: ReadFile = (path) => {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (e) {
    throw new Error(`Can't read the file "${path}": ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** The same job as the `send` command in the desktop app, with Node's fetch as the engine; `via` is a proxy or certificates. */
export async function send(payload: Payload, via?: Via): Promise<ScriptResponseData> {
  const p = prepareRequest(payload, readFile);
  const settings = cleanSettings(payload.settings);
  const started = Date.now();
  const signal = settings.timeoutSecs > 0 ? AbortSignal.timeout(settings.timeoutSecs * 1000) : undefined;
  const answer = (status: number, headers: [string, string][], bytes: Uint8Array) => ({
    status,
    statusText: STATUS_CODES[status] ?? "", // the standard reason, as the desktop app shows it
    headers,
    body: new TextDecoder().decode(bytes),
    size: bytes.length,
    ms: Date.now() - started,
  });
  const timedOut = () => new Error(`The request took longer than ${settings.timeoutSecs} s and was stopped. Change the timeout in the request's settings.`);
  // Node's fetch doesn't say which connection a request goes on, so a named one goes the same way as a proxy does.
  if (via || payload.connection) {
    try {
      const res = await exchange({ method: p.method, url: p.url, headers: p.headers, body: p.bytes ?? p.body, verifySsl: settings.verifySsl, signal, connection: payload.connection }, via ?? { noProxy: "" });
      return answer(res.status, res.headers, res.bytes);
    } catch (e) {
      throw signal?.aborted ? timedOut() : new Error(errorChain(e));
    }
  }
  // shortcut: Node's fetch has no per-request certificate switch (that needs the undici package), so this turns the check
  // off for the process while the request is in flight. Requests run one at a time here, so nothing else is affected.
  const tls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (!settings.verifySsl) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    const res = await fetch(p.url, {
      method: p.method,
      headers: p.headers,
      body: (p.bytes ?? p.body ?? undefined) as BodyInit | undefined,
      redirect: settings.followRedirects ? "follow" : "manual", // Node hands back the 3xx itself, unlike a browser
      signal,
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => k !== "set-cookie" && headers.push([k, v]));
    for (const cookie of res.headers.getSetCookie()) headers.push(["set-cookie", cookie]);
    return answer(res.status, headers, bytes);
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") throw timedOut();
    throw new Error(errorChain(e));
  } finally {
    if (tls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = tls;
  }
}
